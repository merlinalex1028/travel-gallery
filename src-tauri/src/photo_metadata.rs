//! On-demand, read-only metadata. Source documents never become catalog review records.
use crate::{
    catalog::Catalog,
    error::{required, AppError, Result},
    files::{self, FileVersion},
    now,
};
use cap_std::{ambient_authority, fs::Dir};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Condvar, Mutex, Weak,
    },
    thread,
    time::{Duration, Instant},
};

const VERSION: &str = "13.64";
const CACHE_VERSION: u32 = 1;
const LIMIT: u64 = 32 * 1024 * 1024;
const SIDECARS: &[&str] = &["xmp", "exif", "iptc", "iim", "exv", "mie"];

#[derive(Default)]
pub struct Runtime {
    state: Mutex<RuntimeState>,
    serial: Mutex<()>,
}
#[derive(Default)]
struct RuntimeState {
    tasks: HashMap<String, Weak<ReadTask>>,
    requests: HashMap<String, Arc<ReadTask>>,
    cancelled: HashMap<String, i64>,
    stopping: bool,
}
#[derive(Default)]
struct ReadTask {
    subscribers: Mutex<HashSet<String>>,
    cancelled: AtomicBool,
    result: Mutex<Option<Result<Value>>>,
    ready: Condvar,
}
impl ReadTask {
    fn check(&self) -> Result<()> {
        if self.cancelled.load(Ordering::Acquire) {
            Err(AppError::new("CANCELLED", "元数据读取已取消"))
        } else {
            Ok(())
        }
    }
}
impl Runtime {
    pub fn cancel(&self, request: &str) -> bool {
        let mut state = self.state.lock().unwrap();
        state.cancelled.retain(|_, at| now() - *at < 60_000);
        // A cancel can arrive before its queued IPC read registers.
        state.cancelled.insert(request.into(), now());
        if let Some(task) = state.requests.remove(request) {
            let mut subscribers = task.subscribers.lock().unwrap();
            subscribers.remove(request);
            if subscribers.is_empty() {
                task.cancelled.store(true, Ordering::Release);
            }
            task.ready.notify_all();
            true
        } else {
            false
        }
    }
    pub fn cancel_all(&self) {
        let mut state = self.state.lock().unwrap();
        for task in state.requests.values() {
            task.cancelled.store(true, Ordering::Release);
            task.ready.notify_all();
        }
        state.requests.clear();
        state.tasks.clear();
    }
    pub fn shutdown(&self) {
        self.state.lock().unwrap().stopping = true;
        self.cancel_all();
        // The parser polls cancellation, kills and waits for its child before releasing this gate.
        let _finished = self.serial.lock().unwrap();
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub key: String,
    pub group: String,
    pub location: String,
    pub tag: String,
    pub tag_id: Value,
    pub label: String,
    pub value: Value,
    pub display_value: Value,
    pub data_type: Option<String>,
    pub raw_value: Option<Value>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    pub kind: String,
    pub relative_path: String,
    pub format: String,
    pub shared: bool,
    pub status: String,
    pub entries: Vec<Entry>,
    pub issues: Vec<String>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Cached {
    cache_version: u32,
    parser_version: String,
    asset_id: String,
    source_id: String,
    relative_path: String,
    fingerprint: String,
    read_at: i64,
    documents: Vec<Document>,
}
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct SourceDocument {
    relative_path: String,
    format: String,
    kind: String,
    shared: bool,
    version: Option<String>,
    bytes: Option<u64>,
    issue: Option<String>,
}
struct Source {
    id: String,
    root: PathBuf,
    relative: String,
    kind: String,
}

fn source(c: &Connection, aid: &str) -> Result<Source> {
    c.query_row(
        "SELECT a.source_id,s.absolute_path,a.relative_path,a.media_kind FROM media_assets a
         JOIN source_roots s ON s.id=a.source_id WHERE a.id=?",
        [aid],
        |row| {
            Ok(Source {
                id: row.get(0)?,
                root: PathBuf::from(row.get::<_, String>(1)?),
                relative: row.get(2)?,
                kind: row.get(3)?,
            })
        },
    )
    .optional()?
    .ok_or_else(|| AppError::new("ASSET_NOT_FOUND", "照片不存在"))
}
pub(crate) fn cache_name(aid: &str) -> String {
    format!("metadata-{:x}.json", Sha256::digest(aid.as_bytes()))
}
pub(crate) fn is_cache_name(name: &str) -> bool {
    name.strip_prefix("metadata-")
        .and_then(|s| s.strip_suffix(".json"))
        .is_some_and(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
}
fn document(root: &Path, relative: String, kind: &str, shared: bool) -> SourceDocument {
    let path = root.join(&relative);
    let format = path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    let checked = (|| {
        files::safe_relative(Path::new(&relative))?;
        let mut current = root.to_path_buf();
        for part in Path::new(&relative).components() {
            current.push(part);
            if fs::symlink_metadata(&current)?.file_type().is_symlink() {
                return Err(AppError::new(
                    "PERMISSION_DENIED",
                    "元数据来源包含符号链接，已拒绝读取",
                ));
            }
        }
        FileVersion::read(&path)
    })();
    match checked {
        Ok(v) => SourceDocument {
            relative_path: relative,
            format,
            kind: kind.into(),
            shared,
            version: Some(v.token),
            bytes: Some(v.size),
            issue: None,
        },
        Err(e) => SourceDocument {
            relative_path: relative,
            format,
            kind: kind.into(),
            shared,
            version: None,
            bytes: None,
            issue: Some(e.message),
        },
    }
}
fn discover(source: &Source) -> Result<Vec<SourceDocument>> {
    files::safe_relative(Path::new(&source.relative))?;
    files::check_source_access(&source.root)?;
    let relative = Path::new(&source.relative);
    let parent = relative.parent().unwrap_or(Path::new(""));
    let stem = relative.file_stem().unwrap_or_default().to_string_lossy();
    let filename = relative.file_name().unwrap_or_default().to_string_lossy();
    let mut candidates = vec![];
    let mut media_stems = vec![];
    let root = Dir::open_ambient_dir(&source.root, ambient_authority())?;
    let directory = if parent.as_os_str().is_empty() {
        Path::new(".")
    } else {
        parent
    };
    for entry in root.read_dir(directory)? {
        let entry = entry?;
        let path = PathBuf::from(entry.file_name());
        let extension = path
            .extension()
            .unwrap_or_default()
            .to_string_lossy()
            .to_lowercase();
        let name = path
            .file_stem()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        if files::safe_relative(Path::new(&name)).is_err() {
            continue;
        }
        if crate::media::kind(&extension) == Some("image") {
            media_stems.push((name, entry.file_name().to_string_lossy().into_owned()));
        } else if SIDECARS.contains(&extension.as_str()) {
            candidates.push((entry.file_name().to_string_lossy().into_owned(), name));
        }
    }
    let mut result = vec![document(
        &source.root,
        source.relative.clone(),
        "embedded",
        false,
    )];
    for (name, base) in &candidates {
        let exact = base == stem.as_ref() || base == filename.as_ref();
        let folded = base.to_lowercase() == stem.to_lowercase()
            || base.to_lowercase() == filename.to_lowercase();
        if !exact && !folded {
            continue;
        }
        let suffix = Path::new(name)
            .extension()
            .unwrap_or_default()
            .to_string_lossy()
            .to_lowercase();
        let case_candidates = candidates
            .iter()
            .filter(|(other_name, other)| {
                other.to_lowercase() == base.to_lowercase()
                    && Path::new(other_name)
                        .extension()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .to_lowercase()
                        == suffix
            })
            .count();
        let media_cases: HashSet<_> = media_stems
            .iter()
            .filter(|(s, f)| {
                s.to_lowercase() == base.to_lowercase() || f.to_lowercase() == base.to_lowercase()
            })
            .map(|(s, _)| s)
            .collect();
        let ambiguous = !exact && (case_candidates != 1 || media_cases.len() != 1);
        let shared = !ambiguous
            && base.to_lowercase() == stem.to_lowercase()
            && media_stems
                .iter()
                .filter(|(s, _)| s.to_lowercase() == stem.to_lowercase())
                .count()
                > 1;
        let mut doc = document(
            &source.root,
            parent.join(name).to_string_lossy().into_owned(),
            "sidecar",
            shared,
        );
        if ambiguous {
            doc.issue = Some("附属文件大小写匹配存在歧义，未自动读取".into());
        }
        result.push(doc);
    }
    result[1..].sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
    Ok(result)
}
fn fingerprint(documents: &[SourceDocument]) -> String {
    format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(documents).unwrap())
    )
}
fn check_unchanged(source: &Source, expected: &str) -> Result<()> {
    if expected != fingerprint(&discover(source)?) {
        return Err(AppError::new(
            "DB_CONFLICT",
            "原片或附属文件在读取期间发生变化，请刷新",
        ));
    }
    Ok(())
}
fn read_cache(cat: &Catalog, aid: &str) -> Option<Cached> {
    let dir = Dir::open_ambient_dir(&cat.inner.cache, ambient_authority()).ok()?;
    let name = cache_name(aid);
    let stat = dir.symlink_metadata(&name).ok()?;
    if !stat.is_file() || stat.file_type().is_symlink() || stat.len() > LIMIT * 8 {
        return None;
    }
    let mut bytes = vec![];
    dir.open(name)
        .ok()?
        .take(LIMIT * 8 + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() as u64 > LIMIT * 8 {
        return None;
    }
    let value: Cached = serde_json::from_slice(&bytes).ok()?;
    (value.cache_version == CACHE_VERSION
        && value.parser_version == VERSION
        && value.asset_id == aid)
        .then_some(value)
}
fn response(cached: &Cached, stale: bool, from_cache: bool) -> Value {
    json!({"assetId":cached.asset_id,"parserVersion":cached.parser_version,"readAt":cached.read_at,
        "fromCache":from_cache,"stale":stale,"documents":cached.documents})
}

pub fn get(cat: &Catalog, c: &Connection, r: &Value) -> Result<Value> {
    let aid = required(r, "assetId")?;
    let request = required(r, "requestId")?;
    if request.len() > 128 || r.get("refresh").is_some_and(|v| !v.is_boolean()) {
        return Err(AppError::new("INVALID_FILTER", "元数据请求无效"));
    }
    let runtime = &cat.inner.metadata;
    let (task, leader) = {
        let mut state = runtime.state.lock().unwrap();
        state.cancelled.retain(|_, at| now() - *at < 60_000);
        if state.stopping || state.cancelled.contains_key(request) {
            return Err(AppError::new("CANCELLED", "元数据读取已取消"));
        }
        if state.requests.contains_key(request) {
            return Err(AppError::new("INVALID_FILTER", "元数据请求标识已使用"));
        }
        let existing = state
            .tasks
            .get(aid)
            .and_then(Weak::upgrade)
            .filter(|task| !task.cancelled.load(Ordering::Acquire));
        let leader = existing.is_none();
        let task = existing.unwrap_or_else(|| Arc::new(ReadTask::default()));
        task.subscribers.lock().unwrap().insert(request.into());
        state.requests.insert(request.into(), task.clone());
        state.tasks.insert(aid.into(), Arc::downgrade(&task));
        (task, leader)
    };
    if leader {
        let result = (|| {
            let _serial = loop {
                task.check()?;
                if let Ok(guard) = runtime.serial.try_lock() {
                    break guard;
                }
                thread::sleep(Duration::from_millis(15));
            };
            task.check()?;
            read(cat, c, aid, r["refresh"] == true, &task)
        })();
        *task.result.lock().unwrap() = Some(result);
        let mut state = runtime.state.lock().unwrap();
        if state
            .tasks
            .get(aid)
            .and_then(Weak::upgrade)
            .is_some_and(|v| Arc::ptr_eq(&v, &task))
        {
            state.tasks.remove(aid);
        }
        task.ready.notify_all();
    }
    let result = {
        let mut value = task.result.lock().unwrap();
        loop {
            if !task.subscribers.lock().unwrap().contains(request) {
                break Err(AppError::new("CANCELLED", "元数据读取已取消"));
            }
            if let Some(result) = value.as_ref() {
                break result.clone();
            }
            value = task
                .ready
                .wait_timeout(value, Duration::from_millis(50))
                .unwrap()
                .0;
        }
    };
    runtime.state.lock().unwrap().requests.remove(request);
    task.subscribers.lock().unwrap().remove(request);
    result
}

fn read(cat: &Catalog, c: &Connection, aid: &str, refresh: bool, task: &ReadTask) -> Result<Value> {
    let source = source(c, aid)?;
    if source.kind != "image" {
        return Err(AppError::new("ASSET_UNSUPPORTED", "完整元数据仅支持照片"));
    }
    let cached = read_cache(cat, aid)
        .filter(|cache| cache.source_id == source.id && cache.relative_path == source.relative);
    let inputs = match discover(&source) {
        Ok(v) => v,
        Err(e) => return cached.map(|cache| response(&cache, true, true)).ok_or(e),
    };
    let key = fingerprint(&inputs);
    if !refresh {
        if let Some(cache) = cached.filter(|cache| {
            cache.fingerprint == key
                && cache
                    .documents
                    .iter()
                    .all(|d| ["available", "empty"].contains(&d.status.as_str()))
        }) {
            touch_cache(c, aid)?;
            return Ok(response(&cache, false, true));
        }
    }
    let root = Dir::open_ambient_dir(&source.root, ambient_authority())?;
    let mut documents = vec![];
    for input in &inputs {
        task.check()?;
        let mut doc = Document {
            kind: input.kind.clone(),
            relative_path: input.relative_path.clone(),
            format: input.format.clone(),
            shared: input.shared,
            status: "unreadable".into(),
            entries: vec![],
            issues: vec![],
        };
        let result = (|| {
            if let Some(issue) = &input.issue {
                return Err(AppError::new("PERMISSION_DENIED", issue));
            }
            if input.kind == "sidecar" && input.bytes.unwrap_or(0) > LIMIT {
                return Err(AppError::new(
                    "METADATA_LIMIT",
                    "附属文件超过 32 MiB，未完整读取",
                ));
            }
            // A capability-rooted, already-open handle prevents a substituted path escaping the source.
            let file = root.open(&input.relative_path)?.into_std();
            if Some(FileVersion::from_file(&file)?.token) != input.version {
                return Err(AppError::new("DB_CONFLICT", "元数据来源已变化，请刷新"));
            }
            let raw_iptc = ["iptc", "iim"].contains(&input.format.as_str());
            let output = probe(file, raw_iptc, task, Duration::from_secs(30), LIMIT)?;
            parse_output(&output.0, output.1, raw_iptc, &mut doc)?;
            Ok(())
        })();
        if let Err(error) = result {
            if error.code == "CANCELLED" {
                return Err(error);
            }
            doc.issues.push(error.message);
        }
        documents.push(doc);
    }
    task.check()?;
    check_unchanged(&source, &key)?;
    let cache = Cached {
        cache_version: CACHE_VERSION,
        parser_version: VERSION.into(),
        asset_id: aid.into(),
        source_id: source.id,
        relative_path: source.relative,
        fingerprint: key,
        read_at: now(),
        documents,
    };
    // Serialize publication with cache clearing; a cancelled reader cannot repopulate cleared caches.
    {
        let _publish = cat.inner.cache_publish.lock().unwrap();
        task.check()?;
        let mut temporary = tempfile::NamedTempFile::new_in(&cat.inner.cache)?;
        serde_json::to_writer(temporary.as_file_mut(), &cache)?;
        temporary.as_file().sync_all()?;
        temporary
            .persist(cat.inner.cache.join(cache_name(aid)))
            .map_err(|_| AppError::new("INTERNAL", "元数据缓存写入失败"))?;
        touch_cache(c, aid)?;
    }
    cat.trim_cache(c)?;
    Ok(response(&cache, false, false))
}
fn touch_cache(c: &Connection, aid: &str) -> Result<()> {
    c.execute(
        "INSERT OR REPLACE INTO cache_access VALUES(?,'metadata',?)",
        params![aid, now()],
    )?;
    Ok(())
}

fn tool_directory() -> PathBuf {
    let executable = std::env::current_exe().unwrap_or_default();
    let parent = executable.parent().unwrap_or(Path::new(""));
    let bundled = if cfg!(target_os = "macos") {
        parent.join("../Resources/metadata-tools")
    } else {
        parent.join("metadata-tools")
    };
    if cfg!(debug_assertions) && !bundled.join("build-info.json").is_file() {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/metadata-tools")
    } else {
        bundled
    }
}
fn command() -> Result<Command> {
    command_at(&tool_directory())
}
fn command_at(directory: &Path) -> Result<Command> {
    let marker = fs::read(directory.join("build-info.json")).map_err(|_| {
        AppError::new(
            "METADATA_TOOL_MISSING",
            "随包元数据工具缺失，请重新安装应用",
        )
    })?;
    let marker: Value = serde_json::from_slice(&marker)
        .map_err(|_| AppError::new("METADATA_TOOL_MISSING", "随包元数据工具无效"))?;
    if marker["version"] != VERSION {
        return Err(AppError::new(
            "METADATA_TOOL_MISSING",
            "随包元数据工具版本不匹配",
        ));
    }
    let mut cmd = if cfg!(windows) {
        // Target the official portable runtime directly, so kill/wait owns the parser
        // rather than only its launcher (and cannot leave a descendant holding pipes).
        let mut cmd = Command::new(directory.join("exiftool_files/perl.exe"));
        cmd.arg(directory.join("exiftool_files/exiftool.pl"));
        cmd
    } else {
        let mut cmd = Command::new("/usr/bin/perl");
        cmd.arg(directory.join("exiftool"));
        cmd
    };
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    for name in ["PERL5OPT", "PERL5LIB", "PERLLIB", "PERLIO", "EXIFTOOL_HOME"] {
        cmd.env_remove(name);
    }
    cmd.current_dir(directory).env("PATH", "");
    cmd.args([
        "-config",
        "",
        "-json",
        "-G0:1:3:4:5",
        "-D",
        "-l",
        "-struct",
        "-a",
        "-u",
        "-api",
        "SaveFormat=1",
        "-api",
        "SaveBin=1",
        "-api",
        "LimitLongValues=0",
        "-api",
        "StructFormat=JSONQ",
        "-charset",
        "filename=UTF8",
    ]);
    Ok(cmd)
}
fn iptc_tiff(bytes: &[u8]) -> Vec<u8> {
    // TIFF IFD0 tag 33723 (IPTC-NAA), with the original IIM payload unchanged.
    let mut output = b"II\x2a\0\x08\0\0\0\x01\0\xbb\x83\x07\0".to_vec();
    output.extend((bytes.len() as u32).to_le_bytes());
    output.extend(26u32.to_le_bytes());
    output.extend(0u32.to_le_bytes());
    output.extend(bytes);
    output
}
fn probe(
    mut file: File,
    raw_iptc: bool,
    task: &ReadTask,
    timeout: Duration,
    limit: u64,
) -> Result<(Vec<u8>, bool)> {
    let mut cmd = command()?;
    let input = if raw_iptc {
        let mut bytes = vec![];
        (&mut file).take(LIMIT + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 > LIMIT {
            return Err(AppError::new(
                "METADATA_LIMIT",
                "附属文件超过 32 MiB，未完整读取",
            ));
        }
        if bytes.first() != Some(&0x1c) {
            return Err(AppError::new("ASSET_CORRUPT", "IPTC/IIM 数据无效"));
        }
        Some(iptc_tiff(&bytes))
    } else {
        None
    };
    cmd.arg("-")
        .stdin(if raw_iptc {
            Stdio::piped()
        } else {
            Stdio::from(file)
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd
        .spawn()
        .map_err(|_| AppError::new("METADATA_TOOL_MISSING", "无法启动随包元数据工具"))?;
    let overflow = Arc::new(AtomicBool::new(false));
    let read_pipe = |mut stream: Box<dyn Read + Send>, maximum: u64, overflow: Arc<AtomicBool>| {
        thread::spawn(move || {
            let mut output = vec![];
            let result = (&mut stream).take(maximum + 1).read_to_end(&mut output);
            if output.len() as u64 > maximum {
                overflow.store(true, Ordering::Release);
            }
            // Dropping the pipe here unblocks a child exceeding the output limit.
            result.map(|_| output)
        })
    };
    let stdout = read_pipe(
        Box::new(child.stdout.take().unwrap()),
        limit,
        overflow.clone(),
    );
    let stderr = read_pipe(
        Box::new(child.stderr.take().unwrap()),
        64 * 1024,
        overflow.clone(),
    );
    let writer = input.map(|bytes| {
        let mut stdin = child.stdin.take().unwrap();
        thread::spawn(move || stdin.write_all(&bytes))
    });
    let start = Instant::now();
    let result = loop {
        if let Err(error) = task.check() {
            break Err(error);
        }
        if overflow.load(Ordering::Acquire) {
            break Err(AppError::new(
                "METADATA_LIMIT",
                "元数据输出超过安全上限，未完整读取",
            ));
        }
        if start.elapsed() > timeout {
            break Err(AppError::new(
                "METADATA_TIMEOUT",
                "元数据读取超过 30 秒，未完整读取",
            ));
        }
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status.success()),
            Ok(None) => thread::sleep(Duration::from_millis(15)),
            Err(_) => break Err(AppError::new("INTERNAL", "元数据工具运行失败")),
        }
    };
    if result.is_err() {
        let _ = child.kill();
    }
    let _ = child.wait();
    if let Some(writer) = writer {
        let _ = writer.join();
    }
    let output = stdout
        .join()
        .map_err(|_| AppError::new("INTERNAL", "元数据输出读取失败"))??;
    let _ = stderr.join();
    let success = result?;
    if overflow.load(Ordering::Acquire) {
        return Err(AppError::new(
            "METADATA_LIMIT",
            "元数据输出超过安全上限，未完整读取",
        ));
    }
    Ok((output, success))
}
fn parse_output(output: &[u8], success: bool, raw_iptc: bool, doc: &mut Document) -> Result<()> {
    let parsed: Value = serde_json::from_slice(output)
        .map_err(|_| AppError::new("ASSET_CORRUPT", "元数据工具返回了无法解析的内容"))?;
    let fields = parsed
        .get(0)
        .and_then(Value::as_object)
        .ok_or_else(|| AppError::new("ASSET_CORRUPT", "元数据输出缺失"))?;
    if doc.kind == "sidecar" {
        let file_type = fields
            .iter()
            .find(|(key, _)| key.ends_with(":FileType"))
            .and_then(|(_, item)| item["val"].as_str())
            .unwrap_or("");
        let valid = match doc.format.as_str() {
            "xmp" => file_type == "XMP",
            "exif" => ["TIFF", "EXIF"].contains(&file_type),
            "exv" => file_type == "EXV",
            "mie" => file_type == "MIE",
            "iptc" | "iim" => file_type == "TIFF",
            _ => false,
        };
        if !valid {
            return Err(AppError::new(
                "ASSET_CORRUPT",
                "附属文件内容与格式不符，无法读取",
            ));
        }
    }
    for (key, item) in fields {
        let parts: Vec<_> = key.split(':').collect();
        if parts.len() < 2 {
            continue;
        }
        let group = parts[0];
        let tag = parts.last().unwrap().to_string();
        if group == "ExifTool" {
            if ["Error", "Warning"].contains(&tag.as_str()) {
                doc.issues
                    .push(item["val"].as_str().unwrap_or("元数据解析异常").to_owned());
            }
            continue;
        }
        if parts.get(1) == Some(&"System") {
            continue;
        } // stdin transport attributes aren't photo metadata
        if raw_iptc && group != "IPTC" {
            continue;
        }
        let display = item.get("val").unwrap_or(item).clone();
        let value = item.get("num").unwrap_or(&display).clone();
        doc.entries.push(Entry {
            key: key.clone(),
            group: group.into(),
            location: parts[..parts.len() - 1].join(":"),
            tag: tag.clone(),
            tag_id: item.get("id").cloned().unwrap_or(Value::Null),
            label: item["desc"].as_str().unwrap_or(&tag).into(),
            value,
            display_value: display,
            data_type: item["fmt"].as_str().map(str::to_owned),
            raw_value: item
                .get("rat")
                .or_else(|| {
                    // A binary preview/block is represented by its descriptor, never rendered as pixels/hex.
                    if item["val"]
                        .as_str()
                        .is_some_and(|s| s.starts_with("(Binary data "))
                    {
                        None
                    } else {
                        item.get("hex")
                    }
                })
                .cloned(),
        });
    }
    if !success && doc.issues.is_empty() {
        doc.issues.push("解析器未能完整读取此来源".into());
    }
    doc.status = if !doc.issues.is_empty() {
        if doc.entries.is_empty() {
            "unreadable"
        } else {
            "partial"
        }
    } else if doc.entries.is_empty() {
        "empty"
    } else {
        "available"
    }
    .into();
    Ok(())
}

pub(crate) fn remove_source_cache(cat: &Catalog, c: &Connection, sid: &str) -> Result<()> {
    cat.inner.metadata.cancel_all();
    let _publish = cat.inner.cache_publish.lock().unwrap();
    let mut statement = c.prepare("SELECT id FROM media_assets WHERE source_id=?")?;
    for aid in statement.query_map([sid], |row| row.get::<_, String>(0))? {
        let aid = aid?;
        let path = cat.inner.cache.join(cache_name(&aid));
        if fs::symlink_metadata(&path).is_ok_and(|m| m.is_file() && !m.file_type().is_symlink()) {
            fs::remove_file(path)?;
        }
        c.execute(
            "DELETE FROM cache_access WHERE asset_id=? AND variant='metadata'",
            [&aid],
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    // Windows Perl receives argv through the active ANSI code page. Feed fixture
    // arguments as UTF-8 bytes instead, keeping the Chinese-path coverage intact.
    // Production reads continue to pass an already-open file handle, not a path.
    fn write_fixture_metadata(arguments: &[String]) -> std::process::Output {
        assert!(arguments.iter().all(|arg| !arg.contains(['\n', '\r'])));
        let mut cmd = command().unwrap();
        cmd.args(["-@", "-"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = cmd.spawn().unwrap();
        {
            let mut input = child.stdin.take().unwrap();
            input.write_all(arguments.join("\n").as_bytes()).unwrap();
            input.write_all(b"\n").unwrap();
        }
        child.wait_with_output().unwrap()
    }

    struct Fixture {
        temp: tempfile::TempDir,
        catalog: Catalog,
        root: PathBuf,
    }
    impl Fixture {
        fn new() -> Self {
            let temp = tempfile::tempdir().unwrap();
            let root = temp.path().join("相机素材");
            fs::create_dir(&root).unwrap();
            let catalog =
                Catalog::new(&temp.path().join("data"), &temp.path().join("cache")).unwrap();
            let c = catalog.connection().unwrap();
            c.execute("INSERT INTO source_roots(id,display_name,absolute_path,created_at,updated_at) VALUES('source','own fixture',?,0,0)", [root.to_str().unwrap()]).unwrap();
            image::DynamicImage::new_rgb8(16, 12)
                .save(root.join("IMG.jpg"))
                .unwrap();
            c.execute("INSERT INTO media_assets(id,source_id,relative_path,filename,extension,media_kind,byte_size,indexed_at,updated_at) VALUES('photo','source','IMG.jpg','IMG.jpg','jpg','image',0,0,0)", []).unwrap();
            Self {
                temp,
                catalog,
                root,
            }
        }
        fn get(&self) -> Value {
            self.catalog
                .call(
                    "get_asset_metadata",
                    json!({"assetId":"photo","requestId":crate::id()}),
                )
                .unwrap()
        }
        fn xmp(&self, content: &str) {
            fs::write(self.root.join("IMG.xmp"), format!(
                r#"<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
                <rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"
                xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:custom="urn:travel-gallery:test">
                {content}</rdf:Description></rdf:RDF></x:xmpmeta>"#)).unwrap();
        }
    }
    fn has(doc: &Value, tag: &str, expected: &str) -> bool {
        doc["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["tag"] == tag && e["displayValue"].to_string().contains(expected))
    }
    #[test]
    fn real_parser_preserves_structures_languages_custom_fields_and_review_records() {
        let f = Fixture::new();
        f.xmp(r#"<xmp:Rating>5</xmp:Rating>
            <dc:subject><rdf:Bag><rdf:li>山野 📷</rdf:li><rdf:li>second</rdf:li></rdf:Bag></dc:subject>
            <dc:title><rdf:Alt><rdf:li xml:lang="x-default">晨光</rdf:li><rdf:li xml:lang="en-US">Morning</rdf:li></rdf:Alt></dc:title>
            <custom:Info rdf:parseType="Resource"><custom:Place>高原</custom:Place><custom:Code>00123</custom:Code></custom:Info>"#);
        let original = files::sha256(&f.root.join("IMG.jpg"), None).unwrap();
        let sidecar = files::sha256(&f.root.join("IMG.xmp"), None).unwrap();
        let first = f.get();
        assert_eq!(first["documents"].as_array().unwrap().len(), 2);
        let doc = &first["documents"][1];
        assert_eq!(doc["status"], "available", "{doc:#}");
        assert!(has(doc, "Rating", "5"), "{doc:#}");
        assert!(has(doc, "Subject", "山野"));
        assert!(doc.to_string().contains("Morning"));
        assert!(doc.to_string().contains("00123"));
        assert!(doc["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["displayValue"].is_object()));
        assert_eq!(f.get()["fromCache"], true);
        let c = f.catalog.connection().unwrap();
        assert_eq!(
            c.query_row(
                "SELECT rating FROM asset_reviews WHERE asset_id='photo'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        assert_eq!(
            files::sha256(&f.root.join("IMG.jpg"), None).unwrap(),
            original
        );
        assert_eq!(
            files::sha256(&f.root.join("IMG.xmp"), None).unwrap(),
            sidecar
        );
    }
    #[test]
    fn raw_iptc_is_decoded_without_exposing_the_transport_container() {
        let f = Fixture::new();
        let keyword = "own IPTC";
        let mut bytes = vec![0x1c, 2, 25, 0, keyword.len() as u8];
        bytes.extend(keyword.as_bytes());
        fs::write(f.root.join("IMG.iptc"), &bytes).unwrap();
        fs::write(f.root.join("IMG.jpg.IIM"), &bytes).unwrap();
        let result = f.get();
        for doc in result["documents"].as_array().unwrap().iter().skip(1) {
            assert_eq!(doc["status"], "available", "{doc:#}");
            assert!(has(doc, "Keywords", keyword));
            assert!(doc["entries"]
                .as_array()
                .unwrap()
                .iter()
                .all(|e| e["group"] == "IPTC"));
        }
        assert_eq!(fs::read(f.root.join("IMG.iptc")).unwrap(), bytes);
    }
    #[test]
    fn discovery_handles_exact_case_ambiguity_shared_files_and_all_extensions() {
        let f = Fixture::new();
        fs::write(
            f.root.join("IMG.dng"),
            b"own placeholder for association only",
        )
        .unwrap();
        for extension in SIDECARS {
            fs::write(
                f.root.join(format!("IMG.{extension}")),
                b"own invalid metadata",
            )
            .unwrap();
        }
        fs::write(f.root.join("IMG.jpg.XMP"), b"own invalid metadata").unwrap();
        let c = f.catalog.connection().unwrap();
        let src = source(&c, "photo").unwrap();
        let docs = discover(&src).unwrap();
        assert_eq!(docs.len(), 8);
        assert!(docs
            .iter()
            .filter(|d| d.kind == "sidecar" && !d.relative_path.contains(".jpg."))
            .all(|d| d.shared));
        fs::rename(f.root.join("IMG.xmp"), f.root.join("img.xmp")).unwrap();
        fs::remove_file(f.root.join("IMG.dng")).unwrap();
        fs::write(f.root.join("img.dng"), b"another distinct basename").unwrap();
        let docs = discover(&src).unwrap();
        assert!(docs
            .iter()
            .find(|d| d.relative_path == "img.xmp")
            .unwrap()
            .issue
            .is_some());
    }
    #[test]
    fn source_changes_invalidate_cache_and_offline_content_is_marked_stale() {
        let f = Fixture::new();
        f.xmp("<custom:Code>one</custom:Code>");
        let first = f.get();
        assert_eq!(first["fromCache"], false);
        f.xmp("<custom:Code>two</custom:Code>");
        let changed = f.get();
        assert_eq!(changed["fromCache"], false);
        assert!(has(&changed["documents"][1], "Code", "two"));
        fs::remove_file(f.root.join("IMG.xmp")).unwrap();
        assert_eq!(f.get()["documents"].as_array().unwrap().len(), 1);
        fs::rename(&f.root, f.temp.path().join("offline")).unwrap();
        assert_eq!(f.get()["stale"], true);
        let mut c = f.catalog.connection().unwrap();
        f.catalog.clear_cache(&mut c).unwrap();
        assert!(!f.catalog.inner.cache.join(cache_name("photo")).exists());
        assert!(f
            .catalog
            .call(
                "get_asset_metadata",
                json!({"assetId":"photo","requestId":crate::id()})
            )
            .is_err());
    }
    #[test]
    fn changed_inputs_are_rejected_after_parsing_before_cache_publication() {
        let f = Fixture::new();
        f.xmp("<custom:Code>before parsing</custom:Code>");
        let c = f.catalog.connection().unwrap();
        let src = source(&c, "photo").unwrap();
        let key = fingerprint(&discover(&src).unwrap());
        let output = probe(
            File::open(f.root.join("IMG.xmp")).unwrap(),
            false,
            &ReadTask::default(),
            Duration::from_secs(30),
            LIMIT,
        )
        .unwrap();
        assert!(output.1);
        check_unchanged(&src, &key).unwrap();
        f.xmp("<custom:Code>changed after the parser read the file</custom:Code>");
        assert_eq!(check_unchanged(&src, &key).unwrap_err().code, "DB_CONFLICT");
        let key = fingerprint(&discover(&src).unwrap());
        fs::write(f.root.join("IMG.jpg.iim"), [0x1c, 2, 25, 0, 1, b'a']).unwrap();
        assert_eq!(check_unchanged(&src, &key).unwrap_err().code, "DB_CONFLICT");
        let key = fingerprint(&discover(&src).unwrap());
        fs::remove_file(f.root.join("IMG.xmp")).unwrap();
        assert_eq!(check_unchanged(&src, &key).unwrap_err().code, "DB_CONFLICT");
        assert!(!f.catalog.inner.cache.join(cache_name("photo")).exists());
    }
    #[test]
    fn metadata_cache_is_counted_evicted_rebuilt_and_removed_with_its_source() {
        let f = Fixture::new();
        f.xmp("<custom:Code>cache lifecycle</custom:Code>");
        let original = files::sha256(&f.root.join("IMG.jpg"), None).unwrap();
        let sidecar = files::sha256(&f.root.join("IMG.xmp"), None).unwrap();
        f.get();
        let path = f.catalog.inner.cache.join(cache_name("photo"));
        assert_eq!(
            f.catalog.call("cache_stats", json!({})).unwrap()["count"],
            1
        );
        File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_len(120 * 1024 * 1024)
            .unwrap();
        f.catalog
            .call("save_settings", json!({"cacheLimitGb":0.1}))
            .unwrap();
        let c = f.catalog.connection().unwrap();
        f.catalog.trim_cache(&c).unwrap();
        assert!(!path.exists());
        assert_eq!(
            f.catalog.call("cache_stats", json!({})).unwrap()["count"],
            0
        );
        assert_eq!(f.get()["fromCache"], false);
        f.catalog.call("clear_cache", json!({})).unwrap();
        assert!(!path.exists());
        assert_eq!(f.get()["fromCache"], false);
        f.catalog
            .call(
                "remove_source",
                json!({"sourceId":"source","confirmed":true}),
            )
            .unwrap();
        assert!(!path.exists());
        assert_eq!(
            f.catalog.call("cache_stats", json!({})).unwrap()["count"],
            0
        );
        assert_eq!(
            files::sha256(&f.root.join("IMG.jpg"), None).unwrap(),
            original
        );
        assert_eq!(
            files::sha256(&f.root.join("IMG.xmp"), None).unwrap(),
            sidecar
        );
    }
    #[test]
    fn errors_limits_cancellation_and_missing_tools_are_explicit() {
        let f = Fixture::new();
        fs::write(f.root.join("IMG.xmp"), b"not XML").unwrap();
        let result = f.get();
        assert_eq!(result["documents"][1]["status"], "unreadable", "{result:#}");
        let task = ReadTask::default();
        let result = probe(
            File::open(f.root.join("IMG.jpg")).unwrap(),
            false,
            &task,
            Duration::ZERO,
            LIMIT,
        );
        assert_eq!(result.unwrap_err().code, "METADATA_TIMEOUT");
        let result = probe(
            File::open(f.root.join("IMG.jpg")).unwrap(),
            false,
            &task,
            Duration::from_secs(30),
            1,
        );
        assert_eq!(result.unwrap_err().code, "METADATA_LIMIT");
        task.cancelled.store(true, Ordering::Release);
        assert_eq!(task.check().unwrap_err().code, "CANCELLED");
        let request = crate::id();
        f.catalog
            .call("cancel_asset_metadata", json!({"requestId":request}))
            .unwrap();
        assert_eq!(
            f.catalog
                .call(
                    "get_asset_metadata",
                    json!({"assetId":"photo","requestId":request})
                )
                .unwrap_err()
                .code,
            "CANCELLED"
        );
        let env: HashMap<_, _> = command()
            .unwrap()
            .get_envs()
            .map(|(k, v)| (k.to_owned(), v.map(|v| v.to_owned())))
            .collect();
        assert!(env.get(std::ffi::OsStr::new("PERL5OPT")).unwrap().is_none());
        assert_eq!(
            env.get(std::ffi::OsStr::new("PATH")).unwrap().as_deref(),
            Some(std::ffi::OsStr::new(""))
        );
        assert_eq!(
            command_at(f.temp.path()).unwrap_err().code,
            "METADATA_TOOL_MISSING"
        );
        fs::remove_file(f.root.join("IMG.xmp")).unwrap();
        File::create(f.root.join("IMG.xmp"))
            .unwrap()
            .set_len(LIMIT + 1)
            .unwrap();
        let result = f.get();
        assert_eq!(result["documents"][1]["status"], "unreadable");
        assert!(result["documents"][1]["issues"][0]
            .as_str()
            .unwrap()
            .contains("32 MiB"));
    }
    #[test]
    fn duplicate_names_are_retained_and_partial_output_is_not_success() {
        let mut doc = Document {
            kind: "embedded".into(),
            relative_path: "own.jpg".into(),
            format: "jpg".into(),
            shared: false,
            status: "unreadable".into(),
            entries: vec![],
            issues: vec![],
        };
        parse_output(
            br#"[{"EXIF:IFD0:Artist":{"val":"one","id":315},
            "EXIF:IFD0:Copy1:Artist":{"val":"two","id":315},
            "ExifTool:Warning":{"val":"own warning"}}]"#,
            true,
            false,
            &mut doc,
        )
        .unwrap();
        assert_eq!(doc.entries.len(), 2);
        assert_eq!(doc.status, "partial");
    }
    #[test]
    fn shared_reads_survive_one_subscriber_cancelling() {
        let f = Fixture::new();
        let serial = f.catalog.inner.metadata.serial.lock().unwrap();
        let a = crate::id();
        let b = crate::id();
        let cat = f.catalog.clone();
        let aid = a.clone();
        let one = thread::spawn(move || {
            cat.call(
                "get_asset_metadata",
                json!({"assetId":"photo","requestId":aid}),
            )
        });
        let cat = f.catalog.clone();
        let two = thread::spawn(move || {
            cat.call(
                "get_asset_metadata",
                json!({"assetId":"photo","requestId":b}),
            )
        });
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            if f.catalog
                .inner
                .metadata
                .state
                .lock()
                .unwrap()
                .requests
                .len()
                == 2
            {
                break;
            }
            assert!(Instant::now() < deadline);
            thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(
            f.catalog.inner.metadata.state.lock().unwrap().tasks.len(),
            1
        );
        f.catalog
            .call("cancel_asset_metadata", json!({"requestId":a}))
            .unwrap();
        drop(serial);
        assert_eq!(one.join().unwrap().unwrap_err().code, "CANCELLED");
        assert_eq!(two.join().unwrap().unwrap()["assetId"], "photo");
    }
    #[cfg(unix)]
    #[test]
    fn linked_sidecars_and_traversal_never_reach_the_parser() {
        use std::os::unix::fs::symlink;
        let f = Fixture::new();
        let outside = f.temp.path().join("private.xmp");
        fs::write(&outside, b"private sentinel").unwrap();
        symlink(&outside, f.root.join("IMG.xmp")).unwrap();
        let result = f.get();
        assert_eq!(result["documents"][1]["status"], "unreadable");
        assert!(!result.to_string().contains("private sentinel"));
        let c = f.catalog.connection().unwrap();
        c.execute(
            "UPDATE media_assets SET relative_path='../private.xmp' WHERE id='photo'",
            [],
        )
        .unwrap();
        assert!(f
            .catalog
            .call(
                "get_asset_metadata",
                json!({"assetId":"photo","requestId":crate::id()})
            )
            .is_err());
        assert_eq!(fs::read(&outside).unwrap(), b"private sentinel");
    }
    #[test]
    fn owned_image_formats_and_standalone_containers_are_read() {
        let f = Fixture::new();
        let image = image::DynamicImage::new_rgb8(12, 8);
        for extension in ["png", "webp", "tiff"] {
            image.save(f.root.join(format!("own.{extension}"))).unwrap();
            let output = probe(
                File::open(f.root.join(format!("own.{extension}"))).unwrap(),
                false,
                &ReadTask::default(),
                Duration::from_secs(30),
                LIMIT,
            )
            .unwrap();
            assert!(output.1);
            assert!(String::from_utf8_lossy(&output.0).contains("ImageWidth"));
        }
        for extension in ["exif", "exv", "mie"] {
            let output = f.root.join(format!("IMG.{extension}"));
            let result = write_fixture_metadata(&[
                "-EXIF:Artist=own camera 相机".into(),
                "-o".into(),
                output.to_str().unwrap().into(),
            ]);
            assert!(
                result.status.success(),
                "{}",
                String::from_utf8_lossy(&result.stderr)
            );
        }
        let result = f.get();
        assert_eq!(result["documents"].as_array().unwrap().len(), 4);
        for doc in result["documents"].as_array().unwrap().iter().skip(1) {
            assert!(has(doc, "Artist", "own camera 相机"), "{doc:#}");
        }
    }

    #[test]
    fn embedded_exif_iptc_xmp_and_large_values_are_not_limited_to_the_summary() {
        let f = Fixture::new();
        let long = "own long description ".repeat(8000);
        let description = f.root.join("完整说明.txt");
        fs::write(&description, &long).unwrap();
        let mut arguments: Vec<String> = [
            "-overwrite_original",
            "-EXIF:Make=Own Camera",
            "-EXIF:Model=Fixture",
            "-EXIF:WhiteBalance=Manual",
            "-EXIF:ExposureCompensation=0.3",
            "-EXIF:Artist=Own author",
            "-IPTC:Keywords=first",
            "-IPTC:Keywords=second",
            "-XMP-dc:Title=Own title",
        ]
        .into_iter()
        .map(str::to_owned)
        .collect();
        arguments.push(format!("-XMP-dc:Description<={}", description.display()));
        arguments.push(f.root.join("IMG.jpg").to_str().unwrap().into());
        let result = write_fixture_metadata(&arguments);
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        let before = files::sha256(&f.root.join("IMG.jpg"), None).unwrap();
        let result = f.get();
        let doc = &result["documents"][0];
        assert_eq!(doc["status"], "available", "{doc:#}");
        for (tag, text) in [
            ("WhiteBalance", "Manual"),
            ("Artist", "Own author"),
            ("Title", "Own title"),
            ("Keywords", "second"),
            ("Description", long.as_str()),
        ] {
            assert!(has(doc, tag, text), "Missing {tag}");
        }
        assert_eq!(
            files::sha256(&f.root.join("IMG.jpg"), None).unwrap(),
            before
        );
        // A TIFF-based, self-owned DNG exercises RAW metadata without a downloaded camera original.
        image::DynamicImage::new_rgb8(12, 8)
            .save(f.root.join("own.tiff"))
            .unwrap();
        let result = write_fixture_metadata(&[
            "-DNGVersion=1.4.0.0".into(),
            "-EXIF:Make=Own RAW".into(),
            "-o".into(),
            f.root.join("own.dng").to_str().unwrap().into(),
            f.root.join("own.tiff").to_str().unwrap().into(),
        ]);
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        let output = probe(
            File::open(f.root.join("own.dng")).unwrap(),
            false,
            &ReadTask::default(),
            Duration::from_secs(30),
            LIMIT,
        )
        .unwrap();
        assert!(String::from_utf8_lossy(&output.0).contains("DNGVersion"));
    }
    #[cfg(target_os = "macos")]
    #[test]
    fn owned_heic_metadata_is_read_without_a_system_exiftool_installation() {
        let f = Fixture::new();
        let output = f.root.join("own.heic");
        let result = Command::new("/usr/bin/sips")
            .args(["-s", "format", "heic"])
            .arg(f.root.join("IMG.jpg"))
            .arg("--out")
            .arg(&output)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        let result = write_fixture_metadata(&[
            "-overwrite_original".into(),
            "-XMP-dc:Title=Own HEIC title".into(),
            output.to_str().unwrap().into(),
        ]);
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        let before = files::sha256(&output, None).unwrap();
        let result = probe(
            File::open(&output).unwrap(),
            false,
            &ReadTask::default(),
            Duration::from_secs(30),
            LIMIT,
        )
        .unwrap();
        assert!(result.1);
        assert!(String::from_utf8_lossy(&result.0).contains("Own HEIC title"));
        assert_eq!(files::sha256(&output, None).unwrap(), before);
    }
}
