//! Turns probed audio files into books, with no I/O so the rules stay testable.
//!
//! Folder rules follow Audiobookshelf's, so a library laid out for it reads the same here:
//! an M4B file is a book on its own, the other audio files in a folder make one book with
//! a chapter per file, a `CD 1`/`Disc 2`/`Part 3` folder joins its parent's book, and an
//! audio file lying directly in the chosen folder is a book on its own.
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

pub const BOOK_EXTENSIONS: [&str; 9] = [
    "m4b", "mp3", "m4a", "aac", "ogg", "oga", "opus", "flac", "wav",
];
const IMAGE_EXTENSIONS: [&str; 5] = ["jpg", "jpeg", "png", "webp", "gif"];
/// Sidecar covers, best first; any other lone image in the folder is the last resort.
const COVER_STEMS: [&str; 4] = ["cover", "folder", "front", "poster"];
const DISC_PREFIXES: [&str; 5] = ["disc", "disk", "cd", "part", "pt"];
const KEPT_TAGS: [&str; 19] = [
    "title",
    "album",
    "artist",
    "album_artist",
    "composer",
    "narrator",
    "performer",
    "genre",
    "description",
    "synopsis",
    "comment",
    "track",
    "disc",
    "language",
    // Series and the book's place in it, read under the same names Audiobookshelf reads.
    "series",
    "mvnm",
    "series-part",
    "mvin",
    "grouping",
];
/// Words before a book's number in a series folder: `Vol 2 - Title`, `Book 3. Title`.
const SEQUENCE_PREFIXES: [&str; 5] = ["volume", "vol.", "vol", "book", "#"];

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct LocalChapterMark {
    pub title: String,
    pub start_seconds: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct LocalAudiobookChapter {
    /// Stable within the book: a hash of the file's path inside the book.
    pub id: String,
    pub title: String,
    /// Absolute path; book mode plays it directly.
    pub path: String,
    pub duration_sec: f64,
    /// Chapter markers embedded in the file, only when there are two or more.
    pub marks: Vec<LocalChapterMark>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct LocalSeries {
    pub name: String,
    /// The book's place in the series, as written (`2`, `1.5`); None when unknown.
    #[cfg_attr(test, ts(optional = nullable))]
    pub sequence: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct LocalAudiobook {
    /// A hash of the book's path; the frontend prefixes it with `local:`.
    pub id: String,
    /// The chosen folder the book was found in.
    pub folder: String,
    /// The book's own folder, or its file for a single-file book.
    pub path: String,
    pub title: String,
    pub authors: Vec<String>,
    pub narrators: Vec<String>,
    #[cfg_attr(test, ts(optional = nullable))]
    pub description: Option<String>,
    pub genres: Vec<String>,
    #[cfg_attr(test, ts(optional = nullable))]
    pub language: Option<String>,
    /// From the series tags, else from an `Author/Series/Title` folder layout.
    pub series: Vec<LocalSeries>,
    /// An image Harbor copied into its cache, so the WebView may show it.
    #[cfg_attr(test, ts(optional = nullable))]
    pub cover: Option<String>,
    pub duration_sec: f64,
    pub chapters: Vec<LocalAudiobookChapter>,
}

/// What a scan keeps from one file's ffprobe output; cached by path, size and time.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct FileProbe {
    pub duration: f64,
    pub tags: HashMap<String, String>,
    pub marks: Vec<LocalChapterMark>,
    /// The stream index and file extension of embedded cover art.
    pub cover: Option<(u32, String)>,
}

#[derive(Clone, Debug)]
pub struct ProbedFile {
    pub path: PathBuf,
    pub probe: FileProbe,
}

#[derive(Debug)]
pub struct BookDraft {
    pub path: PathBuf,
    pub single_file: bool,
    pub files: Vec<ProbedFile>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum CoverSource {
    Sidecar(PathBuf),
    Embedded {
        file: PathBuf,
        stream: u32,
        ext: String,
    },
}

fn extension(path: &Path) -> Option<String> {
    path.extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase)
}

pub fn is_book_audio(path: &Path) -> bool {
    extension(path).is_some_and(|ext| BOOK_EXTENSIONS.contains(&ext.as_str()))
}

pub fn is_image(path: &Path) -> bool {
    extension(path).is_some_and(|ext| IMAGE_EXTENSIONS.contains(&ext.as_str()))
}

fn is_m4b(path: &Path) -> bool {
    extension(path).as_deref() == Some("m4b")
}

pub fn stable_id(value: &str) -> String {
    let hash = value
        .as_bytes()
        .iter()
        .fold(0xcbf29ce484222325u64, |hash, byte| {
            (hash ^ u64::from(*byte)).wrapping_mul(0x100000001b3)
        });
    format!("{hash:016x}")
}

// ---------------------------------------------------------------------------------------
// ffprobe output

#[derive(Deserialize, Default)]
struct RawProbe {
    #[serde(default)]
    format: RawFormat,
    #[serde(default)]
    streams: Vec<RawStream>,
    #[serde(default)]
    chapters: Vec<RawChapter>,
}

#[derive(Deserialize, Default)]
struct RawFormat {
    #[serde(default)]
    duration: Option<String>,
    #[serde(default)]
    tags: HashMap<String, serde_json::Value>,
}

#[derive(Deserialize, Default)]
struct RawStream {
    #[serde(default)]
    index: u32,
    #[serde(default)]
    codec_type: Option<String>,
    #[serde(default)]
    codec_name: Option<String>,
    #[serde(default)]
    duration: Option<String>,
    #[serde(default)]
    disposition: HashMap<String, i64>,
    #[serde(default)]
    tags: HashMap<String, serde_json::Value>,
}

#[derive(Deserialize, Default)]
struct RawChapter {
    #[serde(default)]
    start_time: Option<String>,
    #[serde(default)]
    tags: HashMap<String, serde_json::Value>,
}

fn seconds(value: Option<&str>) -> Option<f64> {
    value
        .and_then(|text| text.trim().parse::<f64>().ok())
        .filter(|seconds| seconds.is_finite() && *seconds >= 0.0)
}

/// Tag keys are lowercased: Vorbis comments arrive as `TITLE`, MP4 and ID3 as `title`.
fn merge_tags(into: &mut HashMap<String, String>, tags: &HashMap<String, serde_json::Value>) {
    for (key, value) in tags {
        let key = key.to_ascii_lowercase();
        if !KEPT_TAGS.contains(&key.as_str()) || into.contains_key(&key) {
            continue;
        }
        let text = match value {
            serde_json::Value::String(text) => text.trim().to_string(),
            serde_json::Value::Number(number) => number.to_string(),
            _ => continue,
        };
        if !text.is_empty() {
            into.insert(key, text);
        }
    }
}

/// Reads `ffprobe -show_format -show_streams -show_chapters -of json`; None when the file
/// has no audio.
pub fn parse_probe(json: &str) -> Option<FileProbe> {
    let raw: RawProbe = serde_json::from_str(json).ok()?;
    let audio = raw
        .streams
        .iter()
        .find(|stream| stream.codec_type.as_deref() == Some("audio"))?;
    let mut tags = HashMap::new();
    merge_tags(&mut tags, &raw.format.tags);
    // Ogg and Opus keep their comments on the audio stream, not the container.
    merge_tags(&mut tags, &audio.tags);
    let duration = seconds(raw.format.duration.as_deref())
        .or_else(|| seconds(audio.duration.as_deref()))
        .unwrap_or(0.0);
    let mut marks: Vec<LocalChapterMark> = raw
        .chapters
        .iter()
        .filter_map(|chapter| {
            let start_seconds = seconds(chapter.start_time.as_deref())?;
            let title = chapter
                .tags
                .iter()
                .find(|(key, _)| key.eq_ignore_ascii_case("title"))
                .and_then(|(_, value)| value.as_str())
                .map(|title| title.trim().to_string())
                .unwrap_or_default();
            Some(LocalChapterMark {
                title,
                start_seconds,
            })
        })
        .collect();
    marks.sort_by(|a, b| a.start_seconds.total_cmp(&b.start_seconds));
    if marks.len() < 2 {
        marks.clear();
    }
    let cover = raw.streams.iter().find_map(|stream| {
        let attached = stream.disposition.get("attached_pic").copied() == Some(1);
        let ext = match stream.codec_name.as_deref() {
            Some("mjpeg") => "jpg",
            Some("png") => "png",
            _ => return None,
        };
        (attached && stream.codec_type.as_deref() == Some("video"))
            .then(|| (stream.index, ext.to_string()))
    });
    Some(FileProbe {
        duration,
        tags,
        marks,
        cover,
    })
}

// ---------------------------------------------------------------------------------------
// Grouping

/// `CD 1`, `Disc 02`, `disk-3`, `Part 4`: the number when the folder is one part of a book.
fn disc_folder_number(name: &str) -> Option<u32> {
    let lower = name.trim().to_ascii_lowercase();
    let rest = DISC_PREFIXES
        .iter()
        .find_map(|prefix| lower.strip_prefix(prefix))?;
    let digits = rest.trim_start_matches([' ', '-', '_', '.']);
    (!digits.is_empty() && digits.chars().all(|c| c.is_ascii_digit()))
        .then(|| digits.parse().ok())
        .flatten()
}

fn book_folder(root: &Path, dir: &Path) -> PathBuf {
    let is_disc = dir
        .file_name()
        .and_then(|name| name.to_str())
        .and_then(disc_folder_number)
        .is_some();
    match dir.parent() {
        Some(parent) if is_disc && dir != root && parent.starts_with(root) => parent.to_path_buf(),
        _ => dir.to_path_buf(),
    }
}

pub fn group_books(root: &Path, files: Vec<ProbedFile>) -> Vec<BookDraft> {
    let mut books = Vec::new();
    let mut folders: BTreeMap<PathBuf, Vec<ProbedFile>> = BTreeMap::new();
    for file in files {
        let parent = file
            .path
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_default();
        if is_m4b(&file.path) || parent == root {
            books.push(BookDraft {
                path: file.path.clone(),
                single_file: true,
                files: vec![file],
            });
        } else {
            folders
                .entry(book_folder(root, &parent))
                .or_default()
                .push(file);
        }
    }
    for (path, mut files) in folders {
        sort_chapters(&path, &mut files);
        books.push(BookDraft {
            path,
            single_file: false,
            files,
        });
    }
    books
}

fn leading_number(value: Option<&String>) -> Option<u32> {
    let text = value?.trim();
    let digits: String = text.chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse().ok()
}

/// Play order: disc (from a `CD n` folder or the tag), then track numbers when every file
/// has a distinct one, otherwise file names in natural order (`2` before `10`).
fn sort_chapters(book: &Path, files: &mut [ProbedFile]) {
    let disc = |file: &ProbedFile| {
        file.path
            .parent()
            .filter(|dir| *dir != book)
            .and_then(|dir| dir.file_name())
            .and_then(|name| name.to_str())
            .and_then(disc_folder_number)
            .or_else(|| leading_number(file.probe.tags.get("disc")))
            .unwrap_or(0)
    };
    let mut seen = std::collections::HashSet::new();
    let use_tracks = files.iter().all(|file| {
        leading_number(file.probe.tags.get("track"))
            .is_some_and(|track| seen.insert((disc(file), track)))
    });
    let relative = |file: &ProbedFile| {
        file.path
            .strip_prefix(book)
            .unwrap_or(&file.path)
            .to_string_lossy()
            .to_string()
    };
    files.sort_by(|a, b| {
        disc(a)
            .cmp(&disc(b))
            .then_with(|| {
                if use_tracks {
                    leading_number(a.probe.tags.get("track"))
                        .cmp(&leading_number(b.probe.tags.get("track")))
                } else {
                    Ordering::Equal
                }
            })
            .then_with(|| natural_cmp(&relative(a), &relative(b)))
    });
}

/// Compares runs of digits by value and everything else without case.
pub fn natural_cmp(a: &str, b: &str) -> Ordering {
    let mut left = a.chars().peekable();
    let mut right = b.chars().peekable();
    loop {
        match (left.peek().copied(), right.peek().copied()) {
            (None, None) => return a.cmp(b),
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(x), Some(y)) if x.is_ascii_digit() && y.is_ascii_digit() => {
                let take = |chars: &mut std::iter::Peekable<std::str::Chars>| {
                    let mut digits = String::new();
                    while let Some(c) = chars.peek().copied().filter(char::is_ascii_digit) {
                        digits.push(c);
                        chars.next();
                    }
                    digits.trim_start_matches('0').to_string()
                };
                let (x, y) = (take(&mut left), take(&mut right));
                let order = x.len().cmp(&y.len()).then_with(|| x.cmp(&y));
                if order != Ordering::Equal {
                    return order;
                }
            }
            (Some(x), Some(y)) => {
                let order = x.to_lowercase().cmp(y.to_lowercase());
                if order != Ordering::Equal {
                    return order;
                }
                left.next();
                right.next();
            }
        }
    }
}

// ---------------------------------------------------------------------------------------
// Books

fn stem(path: &Path) -> String {
    path.file_stem()
        .or_else(|| path.file_name())
        .map(|name| name.to_string_lossy().trim().to_string())
        .unwrap_or_default()
}

/// The value most files agree on, the first file's on a tie.
fn common_tag(files: &[ProbedFile], keys: &[&str]) -> Option<String> {
    for key in keys {
        let mut counts: Vec<(String, usize)> = Vec::new();
        for file in files {
            if let Some(value) = file.probe.tags.get(*key) {
                match counts.iter_mut().find(|(seen, _)| seen == value) {
                    Some((_, count)) => *count += 1,
                    None => counts.push((value.clone(), 1)),
                }
            }
        }
        let best = counts.iter().map(|(_, count)| *count).max();
        if let Some(best) = best {
            return counts
                .into_iter()
                .find(|(_, count)| *count == best)
                .map(|(value, _)| value);
        }
    }
    None
}

fn names(value: Option<String>) -> Vec<String> {
    value
        .map(|text| {
            text.split(';')
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

pub fn build_book(root: &Path, draft: &BookDraft) -> LocalAudiobook {
    let files = &draft.files;
    let title = if draft.single_file {
        common_tag(files, &["title", "album"])
    } else {
        common_tag(files, &["album"])
    }
    .filter(|title| !title.is_empty())
    .unwrap_or_else(|| stem(&draft.path));
    let chapters: Vec<LocalAudiobookChapter> = files
        .iter()
        .map(|file| {
            let inside = file
                .path
                .strip_prefix(&draft.path)
                .ok()
                .filter(|inside| !inside.as_os_str().is_empty())
                .map(|inside| inside.to_string_lossy().replace('\\', "/"))
                .unwrap_or_else(|| stem(&file.path));
            let chapter_title = if draft.single_file {
                title.clone()
            } else {
                file.probe
                    .tags
                    .get("title")
                    .cloned()
                    .unwrap_or_else(|| stem(&file.path))
            };
            LocalAudiobookChapter {
                id: stable_id(&inside),
                title: chapter_title,
                path: file.path.to_string_lossy().to_string(),
                duration_sec: file.probe.duration,
                marks: file.probe.marks.clone(),
            }
        })
        .collect();
    let path = draft.path.to_string_lossy().to_string();
    LocalAudiobook {
        id: stable_id(&path),
        folder: root.to_string_lossy().to_string(),
        path,
        title,
        authors: names(common_tag(files, &["album_artist", "artist"])),
        narrators: names(common_tag(files, &["narrator", "composer", "performer"])),
        description: common_tag(files, &["description", "synopsis", "comment"]),
        genres: names(common_tag(files, &["genre"])),
        language: common_tag(files, &["language"]),
        series: book_series(root, draft),
        cover: None,
        duration_sec: chapters.iter().map(|chapter| chapter.duration_sec).sum(),
        chapters,
    }
}

/// `Vol 2 - Title`, `Book 3. Title`, `4 - Title`: the leading number of a book folder's
/// name, the way Audiobookshelf reads a series folder's books.
pub fn leading_sequence(name: &str) -> Option<String> {
    let lower = name.trim().to_lowercase();
    let prefixed = SEQUENCE_PREFIXES
        .iter()
        .find_map(|prefix| lower.strip_prefix(prefix))
        .map(|rest| rest.trim_start_matches([' ', '.', '_']));
    let rest = prefixed.unwrap_or(&lower);
    let number: String = rest
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '.')
        .collect();
    let number = number.trim_end_matches('.');
    let whole = number.split('.').next().unwrap_or_default();
    if whole.is_empty() {
        return None;
    }
    let after = rest[number.len()..].trim_start_matches('.');
    let separated = after.starts_with([' ', '-', '_', ')', ']']);
    // Without `Vol`/`Book` in front, only a short number followed by a separator counts, so
    // `1984` or `2001 - A Space Odyssey` keep their names.
    if prefixed.is_none() && (!separated || whole.len() > 3) {
        return None;
    }
    if prefixed.is_some() && !(after.is_empty() || separated) {
        return None;
    }
    let trimmed = number.trim_start_matches('0');
    Some(if trimmed.is_empty() || trimmed.starts_with('.') {
        format!("0{trimmed}")
    } else {
        trimmed.to_string()
    })
}

/// `Name #2; Other #1` from a `grouping` tag, as Audiobookshelf writes it.
fn grouping_series(value: &str) -> Vec<LocalSeries> {
    value
        .split(';')
        .filter_map(|part| {
            let part = part.trim();
            let (name, sequence) = match part.rsplit_once('#') {
                Some((name, sequence)) if !sequence.trim().is_empty() => {
                    (name.trim(), Some(sequence.trim().to_string()))
                }
                _ => (part, None),
            };
            (!name.is_empty()).then(|| LocalSeries {
                name: name.to_string(),
                sequence,
            })
        })
        .collect()
}

/// Tags win; otherwise a book two folders below the chosen one (`Author/Series/Title`)
/// belongs to the middle folder, numbered by its own name.
fn book_series(root: &Path, draft: &BookDraft) -> Vec<LocalSeries> {
    let files = &draft.files;
    if let Some(name) = common_tag(files, &["series", "mvnm"]).filter(|name| !name.is_empty()) {
        let sequence = common_tag(files, &["series-part", "mvin"])
            .filter(|value| !value.is_empty())
            .or_else(|| leading_sequence(&stem(&draft.path)));
        return vec![LocalSeries { name, sequence }];
    }
    if let Some(grouping) = common_tag(files, &["grouping"]) {
        let series = grouping_series(&grouping);
        if !series.is_empty() {
            return series;
        }
    }
    let Ok(inside) = draft.path.strip_prefix(root) else {
        return Vec::new();
    };
    let parts: Vec<String> = inside
        .components()
        .map(|part| part.as_os_str().to_string_lossy().trim().to_string())
        .collect();
    if parts.len() < 3 || parts[parts.len() - 2].is_empty() {
        return Vec::new();
    }
    vec![LocalSeries {
        name: parts[parts.len() - 2].clone(),
        sequence: leading_sequence(&stem(&draft.path)),
    }]
}

/// Where the book's cover comes from. A folder book prefers an image beside its files;
/// a single file prefers its own art, then an image named after it, then a folder cover
/// when the file is not one of several books lying in the chosen folder.
pub fn cover_source(root: &Path, draft: &BookDraft, images: &[PathBuf]) -> Option<CoverSource> {
    let embedded = || {
        draft.files.iter().find_map(|file| {
            file.probe
                .cover
                .as_ref()
                .map(|(stream, ext)| CoverSource::Embedded {
                    file: file.path.clone(),
                    stream: *stream,
                    ext: ext.clone(),
                })
        })
    };
    let named = |wanted: &str| {
        images
            .iter()
            .find(|image| stem(image).eq_ignore_ascii_case(wanted))
            .cloned()
    };
    let folder_cover = || {
        COVER_STEMS
            .iter()
            .find_map(|wanted| named(wanted))
            .or_else(|| (images.len() == 1).then(|| images[0].clone()))
    };
    if draft.single_file {
        let in_root = draft.path.parent() == Some(root);
        embedded()
            .or_else(|| named(&stem(&draft.path)).map(CoverSource::Sidecar))
            .or_else(|| {
                (!in_root)
                    .then(folder_cover)
                    .flatten()
                    .map(CoverSource::Sidecar)
            })
    } else {
        folder_cover().map(CoverSource::Sidecar).or_else(embedded)
    }
}

#[cfg(test)]
#[path = "local_books_tests.rs"]
mod tests;
