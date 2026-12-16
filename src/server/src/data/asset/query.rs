//! This module defines the asset query filters and ordering.
//!
//! The types are the data-layer vocabulary `SqliteRepository::query_assets` accepts. The HTTP
//! layer parses query strings into them, and regex matching stays above the repository.
#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use uuid::Uuid;

/// Which folders a query covers.
///
/// # Examples
///
/// ```
/// use shadowcat::data::asset::query::{AssetFilter, FolderFilter};
/// use shadowcat::data::asset::{Asset, AssetMeta};
/// use shadowcat::data::sqlite::SqliteRepository;
/// use uuid::Uuid;
///
/// # #[tokio::main]
/// # async fn main() {
/// let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
/// let world = repo.create_world("w", 0).await.unwrap();
/// let asset = Asset {
///     id: Uuid::new_v4(),
///     world_id: world.id,
///     storage_key: "w/id".into(),
///     original_name: "map.png".into(),
///     content_type: "image/webp".into(),
///     byte_size: 10,
///     created_by: None,
///     modified_at: 0,
///     version: 1,
///     folder_id: None,
///     tags: vec![],
///     derived_tags: vec![],
///     meta: AssetMeta::unprocessed("image/png", 10),
/// };
/// repo.insert_asset(&asset).await.unwrap();
///
/// // The asset is filed at the world root, so `FolderFilter::Root` matches it.
/// let root_only = AssetFilter {
///     folder: Some(FolderFilter::Root),
///     ..Default::default()
/// };
/// let page = repo
///     .query_assets(world.id, &root_only, Default::default(), Default::default(), None, 10)
///     .await
///     .unwrap();
/// assert_eq!(page.len(), 1);
///
/// // An unrelated folder id excludes the same root-filed asset.
/// let other_folder = AssetFilter {
///     folder: Some(FolderFilter::In {
///         folder: Uuid::new_v4(),
///         recursive: false,
///     }),
///     ..Default::default()
/// };
/// let page = repo
///     .query_assets(world.id, &other_folder, Default::default(), Default::default(), None, 10)
///     .await
///     .unwrap();
/// assert!(page.is_empty());
/// # }
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FolderFilter {
    /// Every asset of the world, wherever filed.
    Any,
    /// Only assets at the world root (`folder_id IS NULL`).
    Root,
    /// Assets filed directly in `folder`, or anywhere under it when `recursive`.
    In {
        /// The folder document id.
        folder: Uuid,
        /// Include every descendant folder.
        recursive: bool,
    },
}

/// Coarse content class.
///
/// # Examples
///
/// ```
/// use shadowcat::data::asset::query::{AssetFilter, AssetKind};
/// use shadowcat::data::asset::{Asset, AssetMeta};
/// use shadowcat::data::sqlite::SqliteRepository;
/// use uuid::Uuid;
///
/// # #[tokio::main]
/// # async fn main() {
/// let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
/// let world = repo.create_world("w", 0).await.unwrap();
/// let asset = Asset {
///     id: Uuid::new_v4(),
///     world_id: world.id,
///     storage_key: "w/id".into(),
///     original_name: "notes.txt".into(),
///     content_type: "text/plain".into(),
///     byte_size: 10,
///     created_by: None,
///     modified_at: 0,
///     version: 1,
///     folder_id: None,
///     tags: vec![],
///     derived_tags: vec![],
///     meta: AssetMeta::unprocessed("text/plain", 10),
/// };
/// repo.insert_asset(&asset).await.unwrap();
///
/// // A `text/plain` asset does not match `AssetKind::Image`.
/// let images = AssetFilter {
///     kind: Some(AssetKind::Image),
///     ..Default::default()
/// };
/// let page = repo
///     .query_assets(world.id, &images, Default::default(), Default::default(), None, 10)
///     .await
///     .unwrap();
/// assert!(page.is_empty());
///
/// let others = AssetFilter {
///     kind: Some(AssetKind::Other),
///     ..Default::default()
/// };
/// let page = repo
///     .query_assets(world.id, &others, Default::default(), Default::default(), None, 10)
///     .await
///     .unwrap();
/// assert_eq!(page.len(), 1);
/// # }
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AssetKind {
    /// `content_type` starts with `image/`.
    Image,
    /// `content_type` starts with `audio/`.
    Audio,
    /// `content_type` is exactly `application/pdf`.
    Pdf,
    /// `content_type` starts with `video/`.
    Video,
    /// Everything else (pass-through uploads), including PDFs and videos.
    Other,
}

/// Sort key of a query; the keyset cursor pairs it with the asset id.
///
/// # Examples
///
/// ```
/// use shadowcat::data::asset::query::AssetSort;
///
/// assert_eq!(AssetSort::default(), AssetSort::Modified);
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum AssetSort {
    /// `lower(original_name)`, then id. SQLite's `lower` folds ASCII letters only.
    Name,
    /// `modified_at`, then id (the default).
    #[default]
    Modified,
    /// `byte_size`, then id.
    Size,
}

/// Direction a query orders in; the id tie-break follows it.
///
/// # Examples
///
/// ```
/// use shadowcat::data::asset::query::AssetSortDirection;
///
/// assert_eq!(AssetSortDirection::default(), AssetSortDirection::Asc);
/// assert_eq!(AssetSortDirection::Desc.sql_word(), "DESC");
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum AssetSortDirection {
    /// Smallest key first (the default).
    #[default]
    Asc,
    /// Largest key first.
    Desc,
}

impl AssetSortDirection {
    /// The SQL keyword that orders in this direction.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::asset::query::AssetSortDirection;
    ///
    /// assert_eq!(AssetSortDirection::Asc.sql_word(), "ASC");
    /// ```
    pub fn sql_word(self) -> &'static str {
        match self {
            AssetSortDirection::Asc => "ASC",
            AssetSortDirection::Desc => "DESC",
        }
    }

    /// The SQL comparison that selects the rows after a cursor in this direction.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::asset::query::AssetSortDirection;
    ///
    /// assert_eq!(AssetSortDirection::Desc.sql_after(), "<");
    /// ```
    pub fn sql_after(self) -> &'static str {
        match self {
            AssetSortDirection::Asc => ">",
            AssetSortDirection::Desc => "<",
        }
    }
}

impl AssetSort {
    /// The SQL expression this sort orders by.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::asset::query::AssetSort;
    ///
    /// assert_eq!(AssetSort::Name.sql_key(), "lower(a.original_name)");
    /// ```
    pub fn sql_key(self) -> &'static str {
        match self {
            AssetSort::Name => "lower(a.original_name)",
            AssetSort::Modified => "a.modified_at",
            AssetSort::Size => "a.byte_size",
        }
    }
}

/// The SQL-evaluated part of an asset query (regex is applied by the caller
/// over the rows this selects).
///
/// # Examples
///
/// ```
/// use shadowcat::data::asset::query::AssetFilter;
/// use shadowcat::data::asset::{Asset, AssetMeta};
/// use shadowcat::data::sqlite::SqliteRepository;
/// use uuid::Uuid;
///
/// # #[tokio::main]
/// # async fn main() {
/// let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
/// let world = repo.create_world("w", 0).await.unwrap();
/// let id = Uuid::new_v4();
/// let asset = Asset {
///     id,
///     world_id: world.id,
///     storage_key: "w/id".into(),
///     original_name: "hero.png".into(),
///     content_type: "image/webp".into(),
///     byte_size: 10,
///     created_by: None,
///     modified_at: 0,
///     version: 1,
///     folder_id: None,
///     tags: vec![],
///     derived_tags: vec![],
///     meta: AssetMeta::unprocessed("image/png", 10),
/// };
/// repo.insert_asset(&asset).await.unwrap();
/// repo.set_asset_tags(id, &["hero".to_string()], &[]).await.unwrap();
///
/// let filter = AssetFilter {
///     tags: vec!["hero".into()],
///     ..Default::default()
/// };
/// let page = repo
///     .query_assets(world.id, &filter, Default::default(), Default::default(), None, 10)
///     .await
///     .unwrap();
/// assert_eq!(page.len(), 1, "every listed tag must be present");
///
/// let filter = AssetFilter {
///     tags: vec!["missing".into()],
///     ..Default::default()
/// };
/// let page = repo
///     .query_assets(world.id, &filter, Default::default(), Default::default(), None, 10)
///     .await
///     .unwrap();
/// assert!(page.is_empty());
/// # }
/// ```
#[derive(Debug, Clone, Default)]
pub struct AssetFilter {
    /// Folder scope.
    pub folder: Option<FolderFilter>,
    /// Every listed tag must be present (explicit or derived).
    pub tags: Vec<String>,
    /// Content class.
    pub kind: Option<AssetKind>,
    /// Full-text query over `original_name` and every tag (explicit and
    /// derived), sanitized by `data::search::build_match`.
    pub query: Option<String>,
    /// Restrict to these asset ids (an id of another world never matches, since the world
    /// scope still applies). `Some(empty)` matches nothing; `None` applies no id filter.
    pub ids: Option<Vec<Uuid>>,
}

/// A keyset position: the sort key and id of the last row already returned.
///
/// # Examples
///
/// ```
/// use shadowcat::data::asset::query::AssetCursor;
/// use shadowcat::http::assets::query::{decode_cursor, encode_cursor};
/// use uuid::Uuid;
///
/// let cursor = AssetCursor {
///     sort_key: "5".into(),
///     id: Uuid::nil(),
/// };
/// // Round-tripping through the wire encoding recovers the same cursor.
/// let round_tripped = decode_cursor(&encode_cursor(&cursor)).unwrap();
/// assert_eq!(round_tripped, cursor);
/// ```
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AssetCursor {
    /// The sort key's textual form (`lower(name)`, or the integer as text).
    pub sort_key: String,
    /// The row id, the tiebreaker.
    pub id: Uuid,
}

/// The sort key of `asset` under `sort`, in the textual form `AssetCursor` carries.
///
/// The `AssetSort::Name` key is the ASCII-lowercased name, the same function as SQLite's `lower`
/// in `AssetSort::sql_key`, so a cursor built from a row compares equal to that row's SQL key.
///
/// # Examples
///
/// ```
/// use shadowcat::data::asset::query::{sort_key_of, AssetSort};
/// use shadowcat::data::asset::{Asset, AssetMeta};
/// use uuid::Uuid;
///
/// let asset = Asset {
///     id: Uuid::nil(),
///     world_id: Uuid::nil(),
///     storage_key: "w/id".into(),
///     original_name: "Map.png".into(),
///     content_type: "image/png".into(),
///     byte_size: 10,
///     created_by: None,
///     modified_at: 42,
///     version: 1,
///     folder_id: None,
///     tags: vec![],
///     derived_tags: vec![],
///     meta: AssetMeta::unprocessed("image/png", 10),
/// };
/// assert_eq!(sort_key_of(&asset, AssetSort::Name), "map.png");
/// assert_eq!(sort_key_of(&asset, AssetSort::Modified), "42");
/// ```
pub fn sort_key_of(asset: &super::Asset, sort: AssetSort) -> String {
    match sort {
        AssetSort::Name => asset.original_name.to_ascii_lowercase(),
        AssetSort::Modified => asset.modified_at.to_string(),
        AssetSort::Size => asset.byte_size.to_string(),
    }
}
