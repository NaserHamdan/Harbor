//! Offline copies of streamed audiobooks. Each book gets a folder under
//! `$APPCACHE/audiobooks/downloads` holding its chapter files, its cover and a manifest;
//! `music_book_play` plays a chapter from that folder whenever the file is there.
use super::local_books::stable_id;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager};
use tokio::io::AsyncWriteExt;

pub const DOWNLOAD_EVENT: &str = "audiobooks://download";
const MANIFEST: &str = "book.json";
const MANIFEST_VERSION: u32 = 1;
const MAX_CHAPTERS: usize = 2_000;
const MAX_ID_LEN: usize = 512;
const MAX_URL_LEN: usize = 16_384;
/// The book as the frontend shows it, kept so its page opens without a connection.
const MAX_BOOK_JSON: usize = 1024 * 1024;
const EMIT_INTERVAL: Duration = Duration::from_millis(250);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
/// A stalled read fails the chapter instead of hanging the download forever.
const READ_TIMEOUT: Duration = Duration::from_secs(60);
const COVER_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_COVER_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct AudiobooksDownloadChapter {
    pub id: String,
    pub url: String,
}

#[derive(Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct AudiobooksDownloadArgs {
    pub book_id: String,
    pub title: String,
    #[serde(default)]
    #[cfg_attr(test, ts(optional = nullable))]
    pub cover: Option<String>,
    /// The frontend's `Audiobook` as JSON, returned untouched by the list.
    pub book: String,
    pub chapters: Vec<AudiobooksDownloadChapter>,
}

#[derive(Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct AudiobooksDownloadTarget {
    pub book_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct AudiobookDownload {
    pub book_id: String,
    pub title: String,
    pub chapter_count: u32,
    pub chapters_done: u32,
    #[cfg_attr(test, ts(type = "number"))]
    pub bytes: u64,
    pub downloading: bool,
    /// Absolute path of the saved cover, for the asset protocol.
    pub cover: Option<String>,
    pub book: String,
}

#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct AudiobookDownloads {
    pub books: Vec<AudiobookDownload>,
    #[cfg_attr(test, ts(type = "number"))]
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub enum AudiobookDownloadPhase {
    Downloading,
    Done,
    Canceled,
    Failed,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct AudiobookDownloadEvent {
    pub book_id: String,
    pub phase: AudiobookDownloadPhase,
    pub chapter_count: u32,
    pub chapters_done: u32,
    /// Bytes of the chapter being fetched, and its length when the server says.
    #[cfg_attr(test, ts(type = "number"))]
    pub received: u64,
    #[cfg_attr(test, ts(type = "number | null"))]
    pub total: Option<u64>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
struct ManifestChapter {
    id: String,
    url: String,
    /// File name inside the book's folder, set once the chapter is complete.
    file: Option<String>,
    bytes: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct Manifest {
    version: u32,
    book_id: String,
    title: String,
    cover_url: Option<String>,
    cover_file: Option<String>,
    book: String,
    chapters: Vec<ManifestChapter>,
}

fn tasks() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    static TASKS: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
    TASKS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn running(book_id: &str) -> bool {
    tasks()
        .lock()
        .map(|tasks| tasks.contains_key(book_id))
        .unwrap_or(false)
}

fn downloads_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_cache_dir()
        .map(|dir| dir.join("audiobooks").join("downloads"))
        .map_err(|error| error.to_string())
}

fn book_dir(root: &Path, book_id: &str) -> PathBuf {
    root.join(stable_id(book_id))
}

fn load_manifest(dir: &Path) -> Option<Manifest> {
    let bytes = std::fs::read(dir.join(MANIFEST)).ok()?;
    serde_json::from_slice::<Manifest>(&bytes)
        .ok()
        .filter(|manifest| manifest.version == MANIFEST_VERSION)
}

fn save_manifest(dir: &Path, manifest: &Manifest) -> Result<(), String> {
    let bytes = serde_json::to_vec(manifest).map_err(|error| error.to_string())?;
    let temp = dir.join(format!("{MANIFEST}.tmp"));
    std::fs::write(&temp, bytes).map_err(|error| error.to_string())?;
    std::fs::rename(&temp, dir.join(MANIFEST)).map_err(|error| error.to_string())
}

fn remote(url: &str) -> bool {
    let url = url.trim();
    (url.starts_with("https://") || url.starts_with("http://"))
        && url.len() <= MAX_URL_LEN
        && !url.contains(['\0', '\r', '\n'])
}

fn valid_id(id: &str) -> bool {
    !id.trim().is_empty() && id.len() <= MAX_ID_LEN && !id.contains('\0')
}

/// A short extension taken from the URL's path, so the saved file opens like the stream.
fn url_extension(url: &str) -> String {
    let path = url.split(['?', '#']).next().unwrap_or("");
    let name = path.rsplit('/').next().unwrap_or("");
    name.rsplit_once('.')
        .map(|(_, ext)| ext.to_ascii_lowercase())
        .filter(|ext| {
            (1..=5).contains(&ext.len()) && ext.chars().all(|c| c.is_ascii_alphanumeric())
        })
        .unwrap_or_else(|| "audio".to_string())
}

fn chapter_file_name(index: usize, chapter: &ManifestChapter) -> String {
    format!(
        "{:04}-{}.{}",
        index + 1,
        stable_id(&chapter.id),
        url_extension(&chapter.url)
    )
}

fn validate(args: &AudiobooksDownloadArgs) -> Result<(), String> {
    if !valid_id(&args.book_id) {
        return Err("Audiobook id is invalid".to_string());
    }
    if args.chapters.is_empty() || args.chapters.len() > MAX_CHAPTERS {
        return Err("Audiobook has no chapters to download".to_string());
    }
    if args.book.len() > MAX_BOOK_JSON {
        return Err("Audiobook details are too large".to_string());
    }
    let mut seen = HashSet::new();
    for chapter in &args.chapters {
        if !valid_id(&chapter.id) || !seen.insert(chapter.id.as_str()) {
            return Err("Audiobook chapter id is invalid".to_string());
        }
        if !remote(&chapter.url) {
            return Err("Only streamed audiobook chapters can be downloaded".to_string());
        }
    }
    Ok(())
}

/// The manifest for a new request: chapters already saved from the same URL are kept,
/// and files no chapter refers to any more are listed for removal.
fn merge_manifest(
    previous: Option<Manifest>,
    args: &AudiobooksDownloadArgs,
) -> (Manifest, Vec<String>) {
    let previous = previous.unwrap_or_default();
    let mut kept: HashMap<(&str, &str), &ManifestChapter> = HashMap::new();
    for chapter in &previous.chapters {
        if chapter.file.is_some() {
            kept.insert((chapter.id.as_str(), chapter.url.as_str()), chapter);
        }
    }
    let chapters: Vec<ManifestChapter> = args
        .chapters
        .iter()
        .map(|chapter| {
            let url = chapter.url.trim().to_string();
            kept.get(&(chapter.id.as_str(), url.as_str()))
                .map(|saved| (*saved).clone())
                .unwrap_or(ManifestChapter {
                    id: chapter.id.clone(),
                    url,
                    file: None,
                    bytes: 0,
                })
        })
        .collect();
    let used: HashSet<&str> = chapters.iter().filter_map(|c| c.file.as_deref()).collect();
    let stale = previous
        .chapters
        .iter()
        .filter_map(|chapter| chapter.file.clone())
        .filter(|file| !used.contains(file.as_str()))
        .collect();
    let cover_url = args
        .cover
        .as_deref()
        .map(str::trim)
        .filter(|url| remote(url))
        .map(str::to_string);
    let cover_file = previous
        .cover_file
        .filter(|_| previous.cover_url == cover_url);
    (
        Manifest {
            version: MANIFEST_VERSION,
            book_id: args.book_id.clone(),
            title: args.title.trim().to_string(),
            cover_url,
            cover_file,
            book: args.book.clone(),
            chapters,
        },
        stale,
    )
}

fn chapter_saved(dir: &Path, chapter: &ManifestChapter) -> bool {
    chapter
        .file
        .as_deref()
        .is_some_and(|file| dir.join(file).is_file())
}

fn summary(dir: &Path, manifest: &Manifest) -> AudiobookDownload {
    let saved: Vec<&ManifestChapter> = manifest
        .chapters
        .iter()
        .filter(|chapter| chapter_saved(dir, chapter))
        .collect();
    AudiobookDownload {
        book_id: manifest.book_id.clone(),
        title: manifest.title.clone(),
        chapter_count: manifest.chapters.len() as u32,
        chapters_done: saved.len() as u32,
        bytes: saved.iter().map(|chapter| chapter.bytes).sum(),
        downloading: running(&manifest.book_id),
        cover: manifest
            .cover_file
            .as_deref()
            .map(|file| dir.join(file))
            .filter(|path| path.is_file())
            .map(|path| path.to_string_lossy().to_string()),
        book: manifest.book.clone(),
    }
}

fn list(root: &Path) -> AudiobookDownloads {
    let mut books: Vec<AudiobookDownload> = std::fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| entry.path().is_dir())
        .filter_map(|entry| {
            let dir = entry.path();
            load_manifest(&dir).map(|manifest| summary(&dir, &manifest))
        })
        .collect();
    books.sort_by(|a, b| a.title.to_lowercase().cmp(&b.title.to_lowercase()));
    let total_bytes = books.iter().map(|book| book.bytes).sum();
    AudiobookDownloads { books, total_bytes }
}

/// The saved file for one chapter, when its download finished and the file is still there.
pub(crate) fn chapter_file(
    app: &tauri::AppHandle,
    book_id: &str,
    chapter_id: &str,
) -> Option<PathBuf> {
    saved_chapter(&downloads_dir(app).ok()?, book_id, chapter_id)
}

fn saved_chapter(root: &Path, book_id: &str, chapter_id: &str) -> Option<PathBuf> {
    if !valid_id(book_id) || !valid_id(chapter_id) {
        return None;
    }
    let dir = book_dir(root, book_id);
    let manifest = load_manifest(&dir)?;
    if manifest.book_id != book_id {
        return None;
    }
    let file = manifest
        .chapters
        .iter()
        .find(|chapter| chapter.id == chapter_id)?
        .file
        .as_deref()?;
    let path = dir.join(file);
    path.is_file().then_some(path)
}

fn ensure_main(window: &tauri::Window) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("Audiobook downloads are managed from the main window".to_string())
    }
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(concat!("Harbor/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(CONNECT_TIMEOUT)
        .read_timeout(READ_TIMEOUT)
        .build()
        .map_err(|error| error.to_string())
}

enum Stop {
    Canceled,
    Failed(String),
}

struct Reporter {
    app: tauri::AppHandle,
    book_id: String,
    chapter_count: u32,
    last: Instant,
}

impl Reporter {
    fn send(
        &mut self,
        phase: AudiobookDownloadPhase,
        done: u32,
        received: u64,
        total: Option<u64>,
        error: Option<String>,
    ) {
        self.last = Instant::now();
        let _ = self.app.emit(
            DOWNLOAD_EVENT,
            AudiobookDownloadEvent {
                book_id: self.book_id.clone(),
                phase,
                chapter_count: self.chapter_count,
                chapters_done: done,
                received,
                total,
                error,
            },
        );
    }

    fn progress(&mut self, done: u32, received: u64, total: Option<u64>) {
        if self.last.elapsed() >= EMIT_INTERVAL {
            self.send(
                AudiobookDownloadPhase::Downloading,
                done,
                received,
                total,
                None,
            );
        }
    }
}

/// Streams one chapter into `<file>.part` and renames it once complete.
async fn fetch_chapter(
    client: &reqwest::Client,
    url: &str,
    target: &Path,
    cancel: &AtomicBool,
    report: &mut (dyn FnMut(u64, Option<u64>) + Send),
) -> Result<u64, Stop> {
    let part = target.with_extension(format!(
        "{}.part",
        target
            .extension()
            .and_then(|ext| ext.to_str())
            .unwrap_or("audio")
    ));
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|error| Stop::Failed(error.without_url().to_string()))?;
    let status = response.status();
    if !status.is_success() {
        return Err(Stop::Failed(format!("HTTP {}", status.as_u16())));
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    if content_type.starts_with("text/") || content_type.contains("json") {
        return Err(Stop::Failed(
            "The server sent a page instead of audio".to_string(),
        ));
    }
    let total = response.content_length();
    let mut file = tokio::fs::File::create(&part)
        .await
        .map_err(|error| Stop::Failed(error.to_string()))?;
    let mut received = 0u64;
    let mut body = response.bytes_stream();
    let outcome = loop {
        if cancel.load(Ordering::Relaxed) {
            break Err(Stop::Canceled);
        }
        match body.next().await {
            Some(Ok(chunk)) => {
                if let Err(error) = file.write_all(&chunk).await {
                    break Err(Stop::Failed(error.to_string()));
                }
                received += chunk.len() as u64;
                report(received, total);
            }
            Some(Err(error)) => break Err(Stop::Failed(error.without_url().to_string())),
            None => break Ok(()),
        }
    };
    let outcome = match outcome {
        Ok(()) if total.is_some_and(|total| total != received) => {
            Err(Stop::Failed("The download ended early".to_string()))
        }
        Ok(()) if received == 0 => Err(Stop::Failed("The server sent an empty file".to_string())),
        other => other,
    };
    let flushed = file.flush().await;
    drop(file);
    match (outcome, flushed) {
        (Ok(()), Ok(())) => {
            tokio::fs::rename(&part, target)
                .await
                .map_err(|error| Stop::Failed(error.to_string()))?;
            Ok(received)
        }
        (Ok(()), Err(error)) => {
            let _ = tokio::fs::remove_file(&part).await;
            Err(Stop::Failed(error.to_string()))
        }
        (Err(stop), _) => {
            let _ = tokio::fs::remove_file(&part).await;
            Err(stop)
        }
    }
}

async fn fetch_cover(client: &reqwest::Client, url: &str, dir: &Path) -> Option<String> {
    let response = tokio::time::timeout(COVER_TIMEOUT, client.get(url).send())
        .await
        .ok()?
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let ext = match response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
    {
        kind if kind.contains("png") => "png",
        kind if kind.contains("webp") => "webp",
        kind if kind.starts_with("image/") => "jpg",
        _ => return None,
    };
    let bytes = tokio::time::timeout(COVER_TIMEOUT, response.bytes())
        .await
        .ok()?
        .ok()?;
    if bytes.is_empty() || bytes.len() > MAX_COVER_BYTES {
        return None;
    }
    let name = format!("cover.{ext}");
    tokio::fs::write(dir.join(&name), &bytes).await.ok()?;
    Some(name)
}

async fn run(app: tauri::AppHandle, dir: PathBuf, mut manifest: Manifest, cancel: Arc<AtomicBool>) {
    let mut reporter = Reporter {
        app,
        book_id: manifest.book_id.clone(),
        chapter_count: manifest.chapters.len() as u32,
        last: Instant::now() - EMIT_INTERVAL,
    };
    let saved = |manifest: &Manifest| {
        manifest
            .chapters
            .iter()
            .filter(|chapter| chapter_saved(&dir, chapter))
            .count() as u32
    };
    let client = match client() {
        Ok(client) => client,
        Err(error) => {
            reporter.send(
                AudiobookDownloadPhase::Failed,
                saved(&manifest),
                0,
                None,
                Some(error),
            );
            return;
        }
    };
    if let Some(url) = manifest.cover_url.clone().filter(|_| {
        manifest
            .cover_file
            .as_deref()
            .is_none_or(|file| !dir.join(file).is_file())
    }) {
        manifest.cover_file = fetch_cover(&client, &url, &dir).await;
        let _ = save_manifest(&dir, &manifest);
    }
    let mut done = saved(&manifest);
    reporter.send(AudiobookDownloadPhase::Downloading, done, 0, None, None);
    for index in 0..manifest.chapters.len() {
        if chapter_saved(&dir, &manifest.chapters[index]) {
            continue;
        }
        let name = chapter_file_name(index, &manifest.chapters[index]);
        let url = manifest.chapters[index].url.clone();
        let result = {
            let mut report =
                |received: u64, total: Option<u64>| reporter.progress(done, received, total);
            fetch_chapter(&client, &url, &dir.join(&name), &cancel, &mut report).await
        };
        match result {
            Ok(bytes) => {
                let chapter = &mut manifest.chapters[index];
                chapter.file = Some(name);
                chapter.bytes = bytes;
                if let Err(error) = save_manifest(&dir, &manifest) {
                    reporter.send(AudiobookDownloadPhase::Failed, done, 0, None, Some(error));
                    return;
                }
                done += 1;
                reporter.send(AudiobookDownloadPhase::Downloading, done, 0, None, None);
            }
            Err(Stop::Canceled) => {
                reporter.send(AudiobookDownloadPhase::Canceled, done, 0, None, None);
                return;
            }
            Err(Stop::Failed(error)) => {
                eprintln!("[harbor::audiobooks] chapter {} failed: {error}", index + 1);
                reporter.send(AudiobookDownloadPhase::Failed, done, 0, None, Some(error));
                return;
            }
        }
    }
    reporter.send(AudiobookDownloadPhase::Done, done, 0, None, None);
}

/// Starts saving a book, or resumes one that stopped; chapters already saved are kept.
/// Returns at once: progress arrives as `audiobooks://download` events.
#[tauri::command]
pub async fn audiobooks_download_start(
    app: tauri::AppHandle,
    window: tauri::Window,
    args: AudiobooksDownloadArgs,
) -> Result<(), String> {
    ensure_main(&window)?;
    validate(&args)?;
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut tasks = tasks().lock().map_err(|error| error.to_string())?;
        if tasks.contains_key(&args.book_id) {
            return Ok(());
        }
        tasks.insert(args.book_id.clone(), cancel.clone());
    }
    let prepared = downloads_dir(&app).and_then(|root| {
        let dir = book_dir(&root, &args.book_id);
        std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
        let (manifest, stale) = merge_manifest(load_manifest(&dir), &args);
        for file in stale {
            let _ = std::fs::remove_file(dir.join(file));
        }
        save_manifest(&dir, &manifest)?;
        Ok((dir, manifest))
    });
    let (dir, manifest) = match prepared {
        Ok(prepared) => prepared,
        Err(error) => {
            if let Ok(mut tasks) = tasks().lock() {
                tasks.remove(&args.book_id);
            }
            return Err(error);
        }
    };
    let book_id = args.book_id.clone();
    tauri::async_runtime::spawn(async move {
        run(app, dir, manifest, cancel).await;
        if let Ok(mut tasks) = tasks().lock() {
            tasks.remove(&book_id);
        }
    });
    Ok(())
}

#[tauri::command]
pub fn audiobooks_download_cancel(
    window: tauri::Window,
    args: AudiobooksDownloadTarget,
) -> Result<(), String> {
    ensure_main(&window)?;
    if let Some(flag) = tasks()
        .lock()
        .map_err(|error| error.to_string())?
        .get(&args.book_id)
    {
        flag.store(true, Ordering::Relaxed);
    }
    Ok(())
}

/// Stops a running download, waits for it to let go of its files, then removes the book.
#[tauri::command]
pub async fn audiobooks_download_delete(
    app: tauri::AppHandle,
    window: tauri::Window,
    args: AudiobooksDownloadTarget,
) -> Result<(), String> {
    ensure_main(&window)?;
    if !valid_id(&args.book_id) {
        return Err("Audiobook id is invalid".to_string());
    }
    audiobooks_download_cancel(
        window,
        AudiobooksDownloadTarget {
            book_id: args.book_id.clone(),
        },
    )?;
    let deadline = Instant::now() + Duration::from_secs(10);
    while running(&args.book_id) && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let dir = book_dir(&downloads_dir(&app)?, &args.book_id);
    match tokio::fs::remove_dir_all(&dir).await {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

#[tauri::command]
pub async fn audiobooks_downloads_list(
    app: tauri::AppHandle,
) -> Result<AudiobookDownloads, String> {
    let root = downloads_dir(&app)?;
    tokio::task::spawn_blocking(move || list(&root))
        .await
        .map_err(|error| error.to_string())
}

#[cfg(test)]
#[path = "downloads_tests.rs"]
mod tests;
