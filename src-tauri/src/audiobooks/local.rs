//! Scans the folders the user picked for audiobooks. ffprobe (bundled with Harbor) reads
//! tags, durations and chapter markers, so M4B, MP3, Opus and FLAC books all read the
//! same way; results are cached by path, size and modified time, so a rescan only probes
//! new or changed files.
use super::local_books::{
    build_book, cover_source, group_books, is_book_audio, is_image, natural_cmp, parse_probe,
    stable_id, CoverSource, FileProbe, LocalAudiobook, ProbedFile,
};
use futures::stream::{self, StreamExt};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{Duration, UNIX_EPOCH};
use tauri::Manager;

// 2: the series tags joined the kept tags.
const CACHE_VERSION: u32 = 2;
const PROBE_TIMEOUT: Duration = Duration::from_secs(30);
const COVER_TIMEOUT: Duration = Duration::from_secs(20);
const PARALLEL_PROBES: usize = 4;
/// Deep enough for `Author/Series/Book/CD 1`, shallow enough to stop at a mistaken drive root.
const MAX_DEPTH: usize = 8;
const MAX_FILES: usize = 20_000;

#[derive(Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct AudiobooksLocalScanArgs {
    pub folders: Vec<String>,
}

#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct LocalAudiobookScan {
    pub books: Vec<LocalAudiobook>,
    /// Chosen folders that are gone or unreadable, such as an unplugged drive.
    pub missing_folders: Vec<String>,
    /// Audio files ffprobe could not read.
    pub unreadable: u32,
    /// True when a folder held more audio files than one scan reads.
    pub truncated: bool,
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct CachedFile {
    size: u64,
    modified_ms: u64,
    /// None when the file could not be read; it is retried once it changes.
    probe: Option<FileProbe>,
}

#[derive(Default, Serialize, Deserialize)]
struct ProbeCache {
    version: u32,
    files: HashMap<String, CachedFile>,
}

struct FoundFile {
    path: PathBuf,
    size: u64,
    modified_ms: u64,
}

#[derive(Default)]
struct FolderListing {
    audio: Vec<FoundFile>,
    images: HashMap<PathBuf, Vec<PathBuf>>,
    truncated: bool,
}

fn scan_lock() -> &'static tokio::sync::Mutex<()> {
    static LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

fn cache_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_cache_dir()
        .map(|dir| dir.join("audiobooks"))
        .map_err(|error| error.to_string())
}

fn load_cache(path: &Path) -> ProbeCache {
    std::fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<ProbeCache>(&bytes).ok())
        .filter(|cache| cache.version == CACHE_VERSION)
        .unwrap_or_default()
}

fn save_cache(path: &Path, cache: &ProbeCache) {
    let Ok(bytes) = serde_json::to_vec(cache) else {
        return;
    };
    let temp = path.with_extension("json.tmp");
    if std::fs::write(&temp, bytes).is_ok() {
        let _ = std::fs::rename(&temp, path);
    }
}

fn hidden(entry: &walkdir::DirEntry) -> bool {
    entry.depth() > 0 && entry.file_name().to_string_lossy().starts_with('.')
}

fn list_folder(root: &Path) -> FolderListing {
    let mut listing = FolderListing::default();
    let walker = walkdir::WalkDir::new(root)
        .follow_links(false)
        .max_depth(MAX_DEPTH)
        .into_iter()
        .filter_entry(|entry| !hidden(entry));
    for entry in walker.flatten() {
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        if is_image(path) {
            if let Some(dir) = path.parent() {
                listing
                    .images
                    .entry(dir.to_path_buf())
                    .or_default()
                    .push(path.to_path_buf());
            }
            continue;
        }
        if !is_book_audio(path) {
            continue;
        }
        if listing.audio.len() >= MAX_FILES {
            listing.truncated = true;
            break;
        }
        let Ok(meta) = entry.metadata() else { continue };
        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|elapsed| elapsed.as_millis() as u64)
            .unwrap_or(0);
        listing.audio.push(FoundFile {
            path: path.to_path_buf(),
            size: meta.len(),
            modified_ms,
        });
    }
    listing
}

async fn probe(ffprobe: &Path, path: &Path) -> Option<FileProbe> {
    let mut cmd = crate::cast_transcode::quiet_command(ffprobe);
    cmd.args([
        "-v",
        "error",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        "-show_chapters",
    ])
    .arg(path);
    crate::proc_guard::configure_std_command(&mut cmd);
    let output = crate::process_output::output(cmd, PROBE_TIMEOUT)
        .await
        .ok()?;
    if !output.status.success() {
        return None;
    }
    parse_probe(&String::from_utf8_lossy(&output.stdout))
}

/// Copies or extracts the cover into the cache, where the WebView's asset scope reaches.
async fn store_cover(
    ffmpeg: Option<&Path>,
    covers: &Path,
    book_id: &str,
    source: CoverSource,
) -> Option<String> {
    let (origin, ext) = match &source {
        CoverSource::Sidecar(path) => (
            path.clone(),
            path.extension()?.to_string_lossy().to_ascii_lowercase(),
        ),
        CoverSource::Embedded { file, ext, .. } => (file.clone(), ext.clone()),
    };
    let modified = std::fs::metadata(&origin)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|elapsed| elapsed.as_millis())
        .unwrap_or(0);
    let version = stable_id(&format!("{}|{modified}", origin.to_string_lossy()));
    let target = covers.join(format!("{book_id}-{version}.{ext}"));
    if target.is_file() {
        return Some(target.to_string_lossy().to_string());
    }
    match source {
        CoverSource::Sidecar(path) => {
            std::fs::copy(&path, &target).ok()?;
        }
        CoverSource::Embedded { file, stream, .. } => {
            let mut cmd = crate::cast_transcode::quiet_command(ffmpeg?);
            cmd.args(["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i"])
                .arg(&file)
                .args([
                    "-map",
                    &format!("0:{stream}"),
                    "-c",
                    "copy",
                    "-frames:v",
                    "1",
                ])
                .arg(&target);
            crate::proc_guard::configure_std_command(&mut cmd);
            let output = crate::process_output::output(cmd, COVER_TIMEOUT)
                .await
                .ok()?;
            if !output.status.success() || !target.is_file() {
                let _ = std::fs::remove_file(&target);
                return None;
            }
        }
    }
    Some(target.to_string_lossy().to_string())
}

fn usable_folder(raw: &str) -> Option<PathBuf> {
    let path = PathBuf::from(raw.trim());
    (path.is_absolute() && path.is_dir()).then_some(path)
}

/// Finds every book in `folders`. The frontend passes all of its folders each time, since
/// cached probes for files outside the scanned folders are kept but nothing else is.
#[tauri::command]
pub async fn audiobooks_local_scan(
    app: tauri::AppHandle,
    window: tauri::Window,
    args: AudiobooksLocalScanArgs,
) -> Result<LocalAudiobookScan, String> {
    if window.label() != "main" {
        return Err("Audiobook folders can only be scanned from the main window".to_string());
    }
    let ffprobe = crate::transcode::locate_ffprobe()
        .ok_or_else(|| "FFmpeg was not found, so audiobook files cannot be read".to_string())?;
    let ffmpeg = crate::transcode::locate_ffmpeg();
    let _guard = scan_lock().lock().await;
    scan(&cache_dir(&app)?, &args.folders, &ffprobe, ffmpeg).await
}

async fn scan(
    dir: &Path,
    folders: &[String],
    ffprobe: &Path,
    ffmpeg: Option<PathBuf>,
) -> Result<LocalAudiobookScan, String> {
    let ffprobe = ffprobe.to_path_buf();
    let covers = dir.join("covers");
    std::fs::create_dir_all(&covers).map_err(|error| error.to_string())?;
    let cache_path = dir.join("local-index.json");

    let mut roots = Vec::new();
    let mut missing_folders = Vec::new();
    for raw in folders {
        match usable_folder(raw) {
            Some(path) if !roots.contains(&path) => roots.push(path),
            Some(_) => {}
            None => missing_folders.push(raw.clone()),
        }
    }

    let (mut cache, listings) = {
        let roots = roots.clone();
        let cache_path = cache_path.clone();
        tokio::task::spawn_blocking(move || {
            let listings: Vec<FolderListing> = roots.iter().map(|root| list_folder(root)).collect();
            (load_cache(&cache_path), listings)
        })
        .await
        .map_err(|error| error.to_string())?
    };

    let stale: Vec<(PathBuf, u64, u64)> = listings
        .iter()
        .flat_map(|listing| listing.audio.iter())
        .filter(|file| {
            cache
                .files
                .get(file.path.to_string_lossy().as_ref())
                .is_none_or(|cached| {
                    cached.size != file.size || cached.modified_ms != file.modified_ms
                })
        })
        .map(|file| (file.path.clone(), file.size, file.modified_ms))
        .collect();
    let probed: Vec<(String, CachedFile)> = stream::iter(stale)
        .map(|(path, size, modified_ms)| {
            let ffprobe = ffprobe.clone();
            async move {
                let probe = probe(&ffprobe, &path).await;
                (
                    path.to_string_lossy().to_string(),
                    CachedFile {
                        size,
                        modified_ms,
                        probe,
                    },
                )
            }
        })
        .buffer_unordered(PARALLEL_PROBES)
        .collect()
        .await;
    cache.files.extend(probed);

    let mut unreadable = 0u32;
    let mut drafts = Vec::new();
    for (root, listing) in roots.iter().zip(&listings) {
        let files: Vec<ProbedFile> = listing
            .audio
            .iter()
            .filter_map(|file| {
                let probe = cache
                    .files
                    .get(file.path.to_string_lossy().as_ref())
                    .and_then(|cached| cached.probe.clone());
                if probe.is_none() {
                    unreadable += 1;
                }
                probe.map(|probe| ProbedFile {
                    path: file.path.clone(),
                    probe,
                })
            })
            .collect();
        for draft in group_books(root, files) {
            let image_dir = if draft.single_file {
                draft
                    .path
                    .parent()
                    .map(Path::to_path_buf)
                    .unwrap_or_default()
            } else {
                draft.path.clone()
            };
            let images = listing.images.get(&image_dir).cloned().unwrap_or_default();
            let source = cover_source(root, &draft, &images);
            drafts.push((build_book(root, &draft), source));
        }
    }

    let mut books: Vec<LocalAudiobook> = stream::iter(drafts)
        .map(|(mut book, source)| {
            let covers = covers.clone();
            let ffmpeg = ffmpeg.clone();
            async move {
                if let Some(source) = source {
                    book.cover = store_cover(ffmpeg.as_deref(), &covers, &book.id, source).await;
                }
                book
            }
        })
        .buffer_unordered(PARALLEL_PROBES)
        .collect()
        .await;
    books.sort_by(|a, b| natural_cmp(&a.title, &b.title).then_with(|| a.path.cmp(&b.path)));

    // Forget files that vanished from a scanned folder; keep everything outside them.
    let seen: std::collections::HashSet<String> = listings
        .iter()
        .flat_map(|listing| listing.audio.iter())
        .map(|file| file.path.to_string_lossy().to_string())
        .collect();
    cache.files.retain(|path, _| {
        seen.contains(path) || !roots.iter().any(|root| Path::new(path).starts_with(root))
    });
    cache.version = CACHE_VERSION;
    tokio::task::spawn_blocking(move || save_cache(&cache_path, &cache))
        .await
        .map_err(|error| error.to_string())?;

    Ok(LocalAudiobookScan {
        books,
        missing_folders,
        unreadable,
        truncated: listings.iter().any(|listing| listing.truncated),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audiobooks::local_books::{LocalAudiobookChapter, LocalChapterMark, LocalSeries};
    use ts_rs::TS;

    #[test]
    fn export_bindings() {
        let cfg = ts_rs::Config::default();
        let decls = [
            AudiobooksLocalScanArgs::decl(&cfg),
            LocalAudiobookScan::decl(&cfg),
            LocalAudiobook::decl(&cfg),
            LocalAudiobookChapter::decl(&cfg),
            LocalChapterMark::decl(&cfg),
            LocalSeries::decl(&cfg),
        ];
        crate::ipc_bindings::check("audiobooks-ipc.ts", "src/audiobooks/local.rs", &decls);
    }

    fn ffmpeg(args: &[&str]) {
        let ffmpeg = crate::transcode::locate_ffmpeg().expect("ffmpeg");
        let status = std::process::Command::new(ffmpeg)
            .args(["-v", "error", "-y"])
            .args(args)
            .status()
            .expect("ffmpeg runs");
        assert!(status.success(), "ffmpeg {args:?}");
    }

    /// Runs only where FFmpeg is installed: builds a chaptered M4B with cover art and a
    /// two-disc MP3 book, scans them twice, and checks the second scan reads the cache.
    #[tokio::test]
    async fn scans_real_files_with_ffprobe() {
        let (Some(ffprobe), Some(_)) = (
            crate::transcode::locate_ffprobe(),
            crate::transcode::locate_ffmpeg(),
        ) else {
            eprintln!("skipped: FFmpeg is not installed");
            return;
        };
        let base =
            std::env::temp_dir().join(format!("harbor-audiobook-scan-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let lib = base.join("lib");
        let cache = base.join("cache");
        std::fs::create_dir_all(lib.join("Ann/Multi/CD 1")).unwrap();
        std::fs::create_dir_all(lib.join("Ann/Multi/CD 2")).unwrap();
        let tone = base.join("tone.wav");
        let cover = base.join("cover.jpg");
        let meta = base.join("meta.txt");
        ffmpeg(&[
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=6",
            tone.to_str().unwrap(),
        ]);
        ffmpeg(&[
            "-f",
            "lavfi",
            "-i",
            "color=c=red:s=32x32:d=1",
            "-frames:v",
            "1",
            cover.to_str().unwrap(),
        ]);
        std::fs::write(
            &meta,
            ";FFMETADATA1\ntitle=Test Book\nartist=Jane Doe\ncomposer=Reader One\n\
             [CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=2000\ntitle=Opening\n\
             [CHAPTER]\nTIMEBASE=1/1000\nSTART=2000\nEND=6000\ntitle=Chapter 1\n",
        )
        .unwrap();
        let m4b = lib.join("Loose.m4b");
        ffmpeg(&[
            "-i",
            tone.to_str().unwrap(),
            "-i",
            meta.to_str().unwrap(),
            "-i",
            cover.to_str().unwrap(),
            "-map",
            "0:a",
            "-map",
            "2:v",
            "-map_metadata",
            "1",
            "-map_chapters",
            "1",
            "-c:a",
            "aac",
            "-c:v",
            "copy",
            "-disposition:v",
            "attached_pic",
            m4b.to_str().unwrap(),
        ]);
        for disc in ["1", "2"] {
            let out = lib.join(format!("Ann/Multi/CD {disc}/0{disc}.mp3"));
            ffmpeg(&[
                "-i",
                tone.to_str().unwrap(),
                "-metadata",
                "album=Multi",
                "-metadata",
                &format!("title=Part {disc}"),
                "-metadata",
                "artist=Ann",
                out.to_str().unwrap(),
            ]);
        }
        std::fs::copy(&cover, lib.join("Ann/Multi/folder.jpg")).unwrap();
        std::fs::write(lib.join("Ann/broken.mp3"), b"not audio").unwrap();

        let folders = vec![
            lib.to_string_lossy().to_string(),
            "/no/such/folder".to_string(),
        ];
        let ffmpeg_bin = crate::transcode::locate_ffmpeg();
        let first = scan(&cache, &folders, &ffprobe, ffmpeg_bin.clone())
            .await
            .unwrap();
        assert_eq!(first.missing_folders, ["/no/such/folder"]);
        assert_eq!(first.unreadable, 1);
        let titles: Vec<&str> = first.books.iter().map(|book| book.title.as_str()).collect();
        // broken.mp3 sits in its own folder book, which has no readable files and no book.
        assert_eq!(titles, ["Multi", "Test Book"]);
        let multi = &first.books[0];
        assert_eq!(multi.authors, ["Ann"]);
        let parts: Vec<&str> = multi
            .chapters
            .iter()
            .map(|chapter| chapter.title.as_str())
            .collect();
        assert_eq!(parts, ["Part 1", "Part 2"]);
        assert!(multi
            .cover
            .as_deref()
            .is_some_and(|path| Path::new(path).is_file()));
        let book = &first.books[1];
        assert_eq!(book.narrators, ["Reader One"]);
        assert!(
            (book.duration_sec - 6.0).abs() < 0.2,
            "{}",
            book.duration_sec
        );
        let marks: Vec<&str> = book.chapters[0]
            .marks
            .iter()
            .map(|mark| mark.title.as_str())
            .collect();
        assert_eq!(marks, ["Opening", "Chapter 1"]);
        let cover_path = book.cover.clone().expect("embedded cover extracted");
        assert!(cover_path.ends_with(".jpg") && Path::new(&cover_path).is_file());

        // A second scan reads every file from the cache: with no ffprobe it still works.
        let again = scan(&cache, &folders, Path::new("/nonexistent/ffprobe"), None)
            .await
            .unwrap();
        assert_eq!(again.books, first.books);
        assert_eq!(again.unreadable, 1);
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn hidden_folders_and_non_audio_files_are_skipped() {
        let root = std::env::temp_dir().join(format!("harbor-audiobooks-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("Book/CD 1")).unwrap();
        std::fs::create_dir_all(root.join(".trash")).unwrap();
        for file in [
            "Book/CD 1/01.mp3",
            "Book/cover.JPG",
            "Book/notes.txt",
            ".trash/old.mp3",
            "Loose.m4b",
        ] {
            std::fs::write(root.join(file), b"x").unwrap();
        }
        let listing = list_folder(&root);
        let mut audio: Vec<String> = listing
            .audio
            .iter()
            .map(|file| {
                file.path
                    .strip_prefix(&root)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/")
            })
            .collect();
        audio.sort();
        assert_eq!(audio, ["Book/CD 1/01.mp3", "Loose.m4b"]);
        assert_eq!(
            listing.images.get(&root.join("Book")).map(Vec::len),
            Some(1)
        );
        assert!(!listing.truncated);
        std::fs::remove_dir_all(&root).unwrap();
    }
}
