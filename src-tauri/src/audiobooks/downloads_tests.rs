use super::*;
use tokio::io::AsyncReadExt;
use ts_rs::TS;

#[test]
fn export_bindings() {
    let cfg = ts_rs::Config::default();
    let decls = [
        AudiobooksDownloadChapter::decl(&cfg),
        AudiobooksDownloadArgs::decl(&cfg),
        AudiobooksDownloadTarget::decl(&cfg),
        AudiobookDownload::decl(&cfg),
        AudiobookDownloads::decl(&cfg),
        AudiobookDownloadPhase::decl(&cfg),
        AudiobookDownloadEvent::decl(&cfg),
    ];
    crate::ipc_bindings::check(
        "audiobook-downloads-ipc.ts",
        "src/audiobooks/downloads.rs",
        &decls,
    );
}

fn temp_root(name: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!(
        "harbor-audiobook-downloads-{name}-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    root
}

fn args(chapters: &[(&str, &str)]) -> AudiobooksDownloadArgs {
    AudiobooksDownloadArgs {
        book_id: "librivox:42".to_string(),
        title: " The Book ".to_string(),
        cover: Some("https://archive.org/cover.jpg".to_string()),
        book: "{\"id\":\"librivox:42\"}".to_string(),
        chapters: chapters
            .iter()
            .map(|(id, url)| AudiobooksDownloadChapter {
                id: id.to_string(),
                url: url.to_string(),
            })
            .collect(),
    }
}

#[test]
fn only_streamed_chapters_with_unique_ids_are_accepted() {
    assert!(validate(&args(&[
        ("s1", "https://a/1.mp3"),
        ("s2", "http://a/2.mp3")
    ]))
    .is_ok());
    assert!(validate(&args(&[])).is_err());
    assert!(validate(&args(&[("s1", "/home/me/1.mp3")])).is_err());
    assert!(validate(&args(&[("s1", "file:///etc/passwd")])).is_err());
    assert!(validate(&args(&[
        ("s1", "https://a/1.mp3"),
        ("s1", "https://a/2.mp3")
    ]))
    .is_err());
    assert!(validate(&args(&[(" ", "https://a/1.mp3")])).is_err());
    let mut bad = args(&[("s1", "https://a/1.mp3")]);
    bad.book_id = String::new();
    assert!(validate(&bad).is_err());
}

#[test]
fn file_names_keep_a_short_extension_from_the_url() {
    assert_eq!(
        url_extension("https://archive.org/x/chapter_01_64kb.mp3"),
        "mp3"
    );
    assert_eq!(url_extension("https://h/a.M4B?token=1#t"), "m4b");
    assert_eq!(url_extension("https://h/stream"), "audio");
    assert_eq!(url_extension("https://h/a.mp3/../x.toolongext"), "audio");
    let chapter = ManifestChapter {
        id: "s1".to_string(),
        url: "https://h/a.mp3".to_string(),
        ..Default::default()
    };
    let name = chapter_file_name(0, &chapter);
    assert!(
        name.starts_with("0001-") && name.ends_with(".mp3"),
        "{name}"
    );
}

#[test]
fn a_new_request_keeps_chapters_saved_from_the_same_url() {
    let previous = Manifest {
        version: MANIFEST_VERSION,
        book_id: "librivox:42".to_string(),
        cover_url: Some("https://archive.org/cover.jpg".to_string()),
        cover_file: Some("cover.jpg".to_string()),
        chapters: vec![
            ManifestChapter {
                id: "s1".to_string(),
                url: "https://a/1.mp3".to_string(),
                file: Some("0001-a.mp3".to_string()),
                bytes: 10,
            },
            ManifestChapter {
                id: "s2".to_string(),
                url: "https://a/old-2.mp3".to_string(),
                file: Some("0002-b.mp3".to_string()),
                bytes: 20,
            },
        ],
        ..Default::default()
    };
    let (manifest, stale) = merge_manifest(
        Some(previous),
        &args(&[("s1", " https://a/1.mp3 "), ("s2", "https://a/2.mp3")]),
    );
    assert_eq!(manifest.title, "The Book");
    assert_eq!(manifest.cover_file.as_deref(), Some("cover.jpg"));
    assert_eq!(manifest.chapters[0].file.as_deref(), Some("0001-a.mp3"));
    assert_eq!(manifest.chapters[0].bytes, 10);
    assert_eq!(manifest.chapters[1].file, None, "the chapter's URL changed");
    assert_eq!(manifest.chapters[1].url, "https://a/2.mp3");
    assert_eq!(stale, ["0002-b.mp3"]);
}

#[test]
fn the_list_and_playback_see_only_finished_files() {
    let root = temp_root("list");
    let (mut manifest, _) = merge_manifest(
        None,
        &args(&[("s1", "https://a/1.mp3"), ("s2", "https://a/2.mp3")]),
    );
    let dir = book_dir(&root, "librivox:42");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("one.mp3"), b"12345").unwrap();
    manifest.chapters[0].file = Some("one.mp3".to_string());
    manifest.chapters[0].bytes = 5;
    // Listed as saved, but the file was removed behind Harbor's back.
    manifest.chapters[1].file = Some("gone.mp3".to_string());
    manifest.chapters[1].bytes = 7;
    save_manifest(&dir, &manifest).unwrap();
    std::fs::create_dir_all(root.join("stray")).unwrap();

    let listed = list(&root);
    assert_eq!(listed.books.len(), 1);
    let book = &listed.books[0];
    assert_eq!(book.book_id, "librivox:42");
    assert_eq!((book.chapters_done, book.chapter_count), (1, 2));
    assert_eq!((book.bytes, listed.total_bytes), (5, 5));
    assert!(!book.downloading);
    assert_eq!(book.cover, None);

    assert_eq!(
        saved_chapter(&root, "librivox:42", "s1"),
        Some(dir.join("one.mp3"))
    );
    assert_eq!(saved_chapter(&root, "librivox:42", "s2"), None);
    assert_eq!(saved_chapter(&root, "librivox:42", "s3"), None);
    assert_eq!(saved_chapter(&root, "librivox:7", "s1"), None);
    std::fs::remove_dir_all(&root).unwrap();
}

/// Serves `body` once over plain HTTP and returns the URL.
async fn serve_once(body: Vec<u8>, content_type: &'static str, declared: Option<usize>) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut request = [0u8; 2048];
        let _ = socket.read(&mut request).await;
        let header = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            declared.unwrap_or(body.len())
        );
        let _ = socket.write_all(header.as_bytes()).await;
        let _ = socket.write_all(&body).await;
        let _ = socket.shutdown().await;
    });
    format!("http://{addr}/chapter.mp3")
}

#[tokio::test]
async fn a_chapter_is_written_whole_or_not_at_all() {
    let root = temp_root("fetch");
    let client = client().unwrap();
    let cancel = AtomicBool::new(false);
    let mut seen = 0u64;

    let url = serve_once(vec![7u8; 70_000], "audio/mpeg", None).await;
    let target = root.join("0001-a.mp3");
    let bytes = fetch_chapter(&client, &url, &target, &cancel, &mut |received, _| {
        seen = received
    })
    .await
    .ok()
    .expect("chapter saved");
    assert_eq!((bytes, seen), (70_000, 70_000));
    assert_eq!(std::fs::read(&target).unwrap().len(), 70_000);
    assert!(!root.join("0001-a.mp3.part").exists());

    let url = serve_once(vec![1u8; 100], "audio/mpeg", Some(500)).await;
    let short = root.join("0002-b.mp3");
    assert!(matches!(
        fetch_chapter(&client, &url, &short, &cancel, &mut |_, _| {}).await,
        Err(Stop::Failed(_))
    ));
    assert!(!short.exists() && !root.join("0002-b.mp3.part").exists());

    let url = serve_once(b"<html>nope</html>".to_vec(), "text/html", None).await;
    assert!(matches!(
        fetch_chapter(&client, &url, &short, &cancel, &mut |_, _| {}).await,
        Err(Stop::Failed(_))
    ));

    let url = serve_once(vec![1u8; 100], "audio/mpeg", None).await;
    cancel.store(true, Ordering::Relaxed);
    assert!(matches!(
        fetch_chapter(&client, &url, &short, &cancel, &mut |_, _| {}).await,
        Err(Stop::Canceled)
    ));
    assert!(!short.exists() && !root.join("0002-b.mp3.part").exists());
    std::fs::remove_dir_all(&root).unwrap();
}
