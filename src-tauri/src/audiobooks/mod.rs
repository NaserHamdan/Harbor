//! Native side of the Audiobooks screen. Everything that plays a book lives in
//! `music::commands::book`; this module finds books and keeps offline copies of them.
pub mod downloads;
pub mod local;
mod local_books;
