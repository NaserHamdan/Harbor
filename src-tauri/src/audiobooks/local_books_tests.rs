use super::*;

fn probe(tags: &[(&str, &str)], duration: f64) -> FileProbe {
    FileProbe {
        duration,
        tags: tags
            .iter()
            .map(|(key, value)| (key.to_string(), value.to_string()))
            .collect(),
        marks: Vec::new(),
        cover: None,
    }
}

fn file(path: &str, tags: &[(&str, &str)]) -> ProbedFile {
    ProbedFile {
        path: PathBuf::from(path),
        probe: probe(tags, 60.0),
    }
}

fn titles(draft: &BookDraft) -> Vec<String> {
    draft
        .files
        .iter()
        .map(|file| file.path.file_name().unwrap().to_string_lossy().to_string())
        .collect()
}

// Trimmed from `ffprobe -show_format -show_streams -show_chapters -of json` on an M4B
// made with `ffmpeg -i in.mp3 -i chapters.txt -map_metadata 1 -c:a aac out.m4b`, with
// cover art attached through `-disposition:v attached_pic`.
const M4B_PROBE: &str = r#"{
  "streams": [
    {"index": 0, "codec_name": "aac", "codec_type": "audio", "duration": "3725.120000",
     "disposition": {"default": 1, "attached_pic": 0}, "tags": {"language": "eng"}},
    {"index": 1, "codec_name": "mjpeg", "codec_type": "video",
     "disposition": {"default": 0, "attached_pic": 1}}
  ],
  "chapters": [
    {"id": 1, "time_base": "1/1000", "start": 905000, "start_time": "905.000000",
     "end": 3725120, "end_time": "3725.120000", "tags": {"title": "Chapter 2"}},
    {"id": 0, "time_base": "1/1000", "start": 0, "start_time": "0.000000",
     "end": 905000, "end_time": "905.000000", "tags": {"title": " Opening Credits "}}
  ],
  "format": {
    "filename": "/books/Dune.m4b", "format_name": "mov,mp4,m4a,3gp,3g2,mj2",
    "duration": "3725.120000",
    "tags": {"major_brand": "M4A ", "title": "Dune", "album": "Dune",
             "artist": "Frank Herbert", "composer": "Scott Brick; Orlagh Cassidy",
             "genre": "Science Fiction", "date": "2007", "description": "A desert planet."}
  }
}"#;

#[test]
fn m4b_probe_keeps_chapters_in_order_cover_and_tags() {
    let parsed = parse_probe(M4B_PROBE).expect("audio");
    assert_eq!(parsed.duration, 3725.12);
    assert_eq!(
        parsed.marks,
        vec![
            LocalChapterMark {
                title: "Opening Credits".into(),
                start_seconds: 0.0
            },
            LocalChapterMark {
                title: "Chapter 2".into(),
                start_seconds: 905.0
            },
        ]
    );
    assert_eq!(parsed.cover, Some((1, "jpg".to_string())));
    assert_eq!(
        parsed.tags.get("composer").map(String::as_str),
        Some("Scott Brick; Orlagh Cassidy")
    );
    assert_eq!(parsed.tags.get("language").map(String::as_str), Some("eng"));
    assert!(!parsed.tags.contains_key("major_brand"));
}

#[test]
fn ogg_comments_on_the_stream_are_read_and_a_lone_chapter_is_dropped() {
    let json = r#"{
      "streams": [{"index": 0, "codec_type": "audio", "codec_name": "opus",
                   "tags": {"TITLE": "Part One", "ARTIST": "Jane Austen", "track": "3"}}],
      "chapters": [{"start_time": "0.000000", "tags": {"title": "Whole"}}],
      "format": {"duration": "120.5", "tags": {"ENCODER": "Lavf"}}
    }"#;
    let parsed = parse_probe(json).expect("audio");
    assert_eq!(
        parsed.tags.get("title").map(String::as_str),
        Some("Part One")
    );
    assert_eq!(
        parsed.tags.get("artist").map(String::as_str),
        Some("Jane Austen")
    );
    assert!(parsed.marks.is_empty());
    assert_eq!(parsed.cover, None);
}

#[test]
fn files_without_audio_or_bad_json_are_not_books() {
    assert!(parse_probe(r#"{"streams":[{"codec_type":"video"}],"format":{}}"#).is_none());
    assert!(parse_probe("not json").is_none());
}

#[test]
fn m4b_files_are_books_and_folders_group_their_files() {
    let root = Path::new("/books");
    let drafts = group_books(
        root,
        vec![
            file("/books/Austen/Emma/02 Chapter.mp3", &[]),
            file("/books/Austen/Emma/01 Chapter.mp3", &[]),
            file("/books/Herbert/Dune.m4b", &[]),
            file("/books/Herbert/Children of Dune.m4b", &[]),
            file("/books/Loose Talk.mp3", &[]),
        ],
    );
    let paths: Vec<_> = drafts
        .iter()
        .map(|draft| (draft.path.to_string_lossy().to_string(), draft.single_file))
        .collect();
    assert_eq!(
        paths,
        vec![
            ("/books/Herbert/Dune.m4b".to_string(), true),
            ("/books/Herbert/Children of Dune.m4b".to_string(), true),
            ("/books/Loose Talk.mp3".to_string(), true),
            ("/books/Austen/Emma".to_string(), false),
        ]
    );
    assert_eq!(titles(&drafts[3]), ["01 Chapter.mp3", "02 Chapter.mp3"]);
}

#[test]
fn disc_folders_join_their_book_in_disc_then_natural_order() {
    let root = Path::new("/books");
    let drafts = group_books(
        root,
        vec![
            file("/books/Moby Dick/CD 2/1.mp3", &[]),
            file("/books/Moby Dick/CD 10/1.mp3", &[]),
            file("/books/Moby Dick/CD 1/10.mp3", &[]),
            file("/books/Moby Dick/CD 1/9.mp3", &[]),
        ],
    );
    assert_eq!(drafts.len(), 1);
    let order: Vec<String> = drafts[0]
        .files
        .iter()
        .map(|file| {
            file.path
                .strip_prefix("/books/Moby Dick")
                .unwrap()
                .to_string_lossy()
                .to_string()
        })
        .collect();
    assert_eq!(
        order,
        ["CD 1/9.mp3", "CD 1/10.mp3", "CD 2/1.mp3", "CD 10/1.mp3"]
    );
}

#[test]
fn a_chosen_book_folder_with_disc_folders_is_one_book() {
    let root = Path::new("/books/Moby Dick");
    let drafts = group_books(
        root,
        vec![
            file("/books/Moby Dick/CD 1/1.mp3", &[]),
            file("/books/Moby Dick/CD 2/1.mp3", &[]),
        ],
    );
    assert_eq!(drafts.len(), 1);
    assert_eq!(drafts[0].path, PathBuf::from("/books/Moby Dick"));
}

#[test]
fn track_tags_order_chapters_only_when_every_file_has_a_distinct_one() {
    let root = Path::new("/b");
    let tagged = group_books(
        root,
        vec![
            file("/b/x/a.mp3", &[("track", "2/3")]),
            file("/b/x/b.mp3", &[("track", "1/3")]),
            file("/b/x/c.mp3", &[("track", "3/3")]),
        ],
    );
    assert_eq!(titles(&tagged[0]), ["b.mp3", "a.mp3", "c.mp3"]);
    let partly = group_books(
        root,
        vec![
            file("/b/x/a.mp3", &[("track", "2")]),
            file("/b/x/b.mp3", &[]),
            file("/b/x/c.mp3", &[("track", "1")]),
        ],
    );
    assert_eq!(titles(&partly[0]), ["a.mp3", "b.mp3", "c.mp3"]);
    let repeated = group_books(
        root,
        vec![
            file("/b/x/b.mp3", &[("track", "1")]),
            file("/b/x/a.mp3", &[("track", "1")]),
        ],
    );
    assert_eq!(titles(&repeated[0]), ["a.mp3", "b.mp3"]);
}

#[test]
fn natural_order_compares_numbers_by_value() {
    let mut names = vec![
        "Chapter 10",
        "chapter 2",
        "Chapter 1",
        "Chapter 01b",
        "Intro",
    ];
    names.sort_by(|a, b| natural_cmp(a, b));
    assert_eq!(
        names,
        [
            "Chapter 1",
            "Chapter 01b",
            "chapter 2",
            "Chapter 10",
            "Intro"
        ]
    );
}

#[test]
fn folder_books_take_the_common_album_and_name_their_chapters() {
    let root = Path::new("/books");
    let drafts = group_books(
        root,
        vec![
            file(
                "/books/Emma/01.mp3",
                &[
                    ("album", "Emma"),
                    ("artist", "Jane Austen"),
                    ("title", "Volume I, Chapter 1"),
                ],
            ),
            file(
                "/books/Emma/02.mp3",
                &[("album", "Emma"), ("artist", "Jane Austen")],
            ),
            file(
                "/books/Emma/03.mp3",
                &[("album", "Emma (Disc 2)"), ("composer", "Juliet Stevenson")],
            ),
        ],
    );
    let book = build_book(root, &drafts[0]);
    assert_eq!(book.title, "Emma");
    assert_eq!(book.authors, ["Jane Austen"]);
    assert_eq!(book.narrators, ["Juliet Stevenson"]);
    assert_eq!(book.duration_sec, 180.0);
    assert_eq!(book.id, stable_id("/books/Emma"));
    assert_eq!(book.folder, "/books");
    let names: Vec<_> = book
        .chapters
        .iter()
        .map(|chapter| chapter.title.as_str())
        .collect();
    assert_eq!(names, ["Volume I, Chapter 1", "02", "03"]);
    assert_eq!(book.chapters[0].id, stable_id("01.mp3"));
    assert_eq!(book.chapters[0].path, "/books/Emma/01.mp3");
}

#[test]
fn an_untagged_folder_book_is_named_after_its_folder() {
    let root = Path::new("/books");
    let drafts = group_books(root, vec![file("/books/The Hobbit/01.mp3", &[])]);
    let book = build_book(root, &drafts[0]);
    assert_eq!(book.title, "The Hobbit");
    assert!(book.authors.is_empty());
}

#[test]
fn a_single_m4b_is_one_chapter_carrying_its_markers() {
    let root = Path::new("/books");
    let mut dune = file("/books/Herbert/Dune.m4b", &[]);
    dune.probe = parse_probe(M4B_PROBE).unwrap();
    let drafts = group_books(root, vec![dune]);
    let book = build_book(root, &drafts[0]);
    assert_eq!(book.title, "Dune");
    assert_eq!(book.authors, ["Frank Herbert"]);
    assert_eq!(book.narrators, ["Scott Brick", "Orlagh Cassidy"]);
    assert_eq!(book.description.as_deref(), Some("A desert planet."));
    assert_eq!(book.genres, ["Science Fiction"]);
    assert_eq!(book.chapters.len(), 1);
    assert_eq!(book.chapters[0].title, "Dune");
    assert_eq!(book.chapters[0].marks.len(), 2);
    assert_eq!(book.chapters[0].id, stable_id("Dune"));
}

#[test]
fn covers_prefer_folder_art_for_folders_and_own_art_for_files() {
    let root = Path::new("/books");
    let mut tagged = file("/books/Emma/01.mp3", &[]);
    tagged.probe.cover = Some((1, "png".into()));
    let folder = group_books(root, vec![tagged.clone()]);
    let images = vec![
        PathBuf::from("/books/Emma/back.jpg"),
        PathBuf::from("/books/Emma/Cover.JPG"),
    ];
    assert_eq!(
        cover_source(root, &folder[0], &images),
        Some(CoverSource::Sidecar(PathBuf::from("/books/Emma/Cover.JPG")))
    );
    assert_eq!(
        cover_source(root, &folder[0], &[]),
        Some(CoverSource::Embedded {
            file: PathBuf::from("/books/Emma/01.mp3"),
            stream: 1,
            ext: "png".into()
        })
    );

    let loose = group_books(root, vec![file("/books/Dune.m4b", &[])]);
    let root_images = vec![PathBuf::from("/books/cover.jpg")];
    assert_eq!(cover_source(root, &loose[0], &root_images), None);
    let named = vec![
        PathBuf::from("/books/cover.jpg"),
        PathBuf::from("/books/dune.png"),
    ];
    assert_eq!(
        cover_source(root, &loose[0], &named),
        Some(CoverSource::Sidecar(PathBuf::from("/books/dune.png")))
    );

    let filed = group_books(root, vec![file("/books/Herbert/Dune.m4b", &[])]);
    let lone = vec![PathBuf::from("/books/Herbert/art.webp")];
    assert_eq!(
        cover_source(root, &filed[0], &lone),
        Some(CoverSource::Sidecar(PathBuf::from(
            "/books/Herbert/art.webp"
        )))
    );
}

#[test]
fn series_folder_names_give_the_book_its_place() {
    assert_eq!(leading_sequence("Vol 2 - Title").as_deref(), Some("2"));
    assert_eq!(leading_sequence("Book 03. Title").as_deref(), Some("3"));
    assert_eq!(leading_sequence("1.5 - Novella").as_deref(), Some("1.5"));
    assert_eq!(leading_sequence("4 - Title").as_deref(), Some("4"));
    assert_eq!(leading_sequence("Volume 7").as_deref(), Some("7"));
    assert_eq!(leading_sequence("1984"), None);
    assert_eq!(leading_sequence("2001 - A Space Odyssey"), None);
    assert_eq!(leading_sequence("Bookshop Tales"), None);
    assert_eq!(leading_sequence("Dune"), None);
}

#[test]
fn series_come_from_tags_then_grouping_then_the_folder_layout() {
    let root = Path::new("/books");
    let tagged = group_books(
        root,
        vec![file(
            "/books/Dune.m4b",
            &[
                ("title", "Dune"),
                ("series", "Dune Chronicles"),
                ("series-part", "1"),
            ],
        )],
    );
    assert_eq!(
        build_book(root, &tagged[0]).series,
        vec![LocalSeries {
            name: "Dune Chronicles".into(),
            sequence: Some("1".into()),
        }]
    );
    let grouped = group_books(
        root,
        vec![file(
            "/books/Mort.m4b",
            &[("grouping", "Discworld #4; Death #1")],
        )],
    );
    assert_eq!(
        build_book(root, &grouped[0]).series,
        vec![
            LocalSeries {
                name: "Discworld".into(),
                sequence: Some("4".into()),
            },
            LocalSeries {
                name: "Death".into(),
                sequence: Some("1".into()),
            },
        ]
    );
    let laid_out = group_books(
        root,
        vec![
            file(
                "/books/Terry Goodkind/Sword of Truth/Vol 1 - Wizards First Rule/01.mp3",
                &[],
            ),
            file(
                "/books/Terry Goodkind/Sword of Truth/Vol 1 - Wizards First Rule/02.mp3",
                &[],
            ),
            file("/books/Terry Goodkind/Stone of Tears/01.mp3", &[]),
        ],
    );
    let series: Vec<Vec<LocalSeries>> = laid_out
        .iter()
        .map(|draft| build_book(root, draft).series)
        .collect();
    assert!(series.contains(&vec![LocalSeries {
        name: "Sword of Truth".into(),
        sequence: Some("1".into()),
    }]));
    // Author/Title is two levels, not a series.
    assert!(series.contains(&Vec::new()));
}
