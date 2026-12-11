// Shaped after the LibriVox JSON feed (https://librivox.org/api/info): numbers as
// strings, mixed http/https links, HTML descriptions and occasional empty fields.

export const librivoxList = {
  books: [
    {
      id: "52",
      title: "Emma",
      description:
        "<p>Emma Woodhouse is <em>handsome</em>, clever &amp; rich.</p><p>Second line.</p>",
      language: "English",
      num_sections: "55",
      totaltimesecs: 112530,
      url_librivox: "http://librivox.org/emma-by-jane-austen/",
      coverart_jpg: "http://archive.org/download/emma_solo_librivox/emma_1001.jpg",
      coverart_thumbnail: "https://archive.org/download/emma_solo_librivox/emma_1001_thumb.jpg",
      authors: [{ id: "68", first_name: "Jane", last_name: "Austen" }],
    },
    {
      id: "",
      title: "Broken entry without an id",
      authors: [],
    },
    {
      id: "7",
      title: "Anonymous Poems",
      description: "",
      language: "English",
      num_sections: "3",
      totaltimesecs: "",
      authors: [{ id: "18", first_name: "", last_name: "Anonymous" }],
    },
  ],
};

export const librivoxDetail = {
  books: [
    {
      id: "52",
      title: "Emma",
      description: "<p>Emma Woodhouse is handsome.</p>",
      language: "English",
      num_sections: "3",
      totaltimesecs: "7200",
      url_librivox: "https://librivox.org/emma-by-jane-austen/",
      url_iarchive: "http://www.archive.org/details/emma_solo_librivox",
      coverart_jpg: "https://archive.org/download/emma_solo_librivox/emma_1001.jpg",
      authors: [{ id: "68", first_name: "Jane", last_name: "Austen" }],
      genres: [
        { id: "1", name: "General Fiction" },
        { id: "2", name: "Romance" },
      ],
      sections: [
        {
          id: "903",
          section_number: "2",
          title: "Chapter 2",
          listen_url: "",
          file_name: "emma_02_austen_64kb.mp3",
          playtime: "00:20:05",
          readers: [{ reader_id: "11", display_name: "Sherry Crowther" }],
        },
        {
          id: "902",
          section_number: "1",
          title: "Chapter 1",
          listen_url: "http://www.archive.org/download/emma_solo_librivox/emma_01_austen_64kb.mp3",
          file_name: "emma_01_austen_64kb.mp3",
          playtime: "1830",
          readers: [
            { reader_id: "11", display_name: "Sherry Crowther" },
            { reader_id: "11", display_name: "Sherry Crowther" },
          ],
        },
        {
          id: "904",
          section_number: "3",
          title: "",
          listen_url: "https://archive.org/download/emma_solo_librivox/emma_03_austen_64kb.mp3",
          playtime: "",
          readers: [{ reader_id: "12", display_name: "Kara Shallenberg" }],
        },
        {
          id: "905",
          section_number: "4",
          title: "Lost section",
          listen_url: "",
          file_name: "",
          playtime: "600",
          readers: [],
        },
      ],
    },
  ],
};
