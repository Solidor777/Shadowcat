//! The world an item belongs to.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use uuid::Uuid;

use crate::data::document::world_of;
use crate::data::engine::ASSET_FOLDER_DOC_TYPE;
use crate::data::repository::Repository;
use crate::http::error::AppError;
use crate::http::AppState;

/// An item that is named by its own id and belongs to one world.
#[derive(Debug, Clone, Copy)]
pub(crate) enum ItemRef {
    /// A document.
    Document(Uuid),
    /// A stored file.
    Asset(Uuid),
    /// A folder of stored files, which is a document of that kind.
    AssetFolder(Uuid),
    /// A file that is being sent in parts.
    Upload(Uuid),
}

/// The world `item` belongs to.
///
/// # Errors
///
/// `AppError::NotFound` when there is no such item, or when it is a document outside every world.
pub(crate) async fn world_of_item(state: &AppState, item: ItemRef) -> Result<Uuid, AppError> {
    let world = match item {
        ItemRef::Document(id) => state
            .repo
            .get_document(id)
            .await?
            .and_then(|d| world_of(&d)),
        ItemRef::AssetFolder(id) => {
            let folder = state.repo.get_document(id).await?;
            let folder = folder.filter(|d| d.doc_type == ASSET_FOLDER_DOC_TYPE);
            folder.and_then(|d| world_of(&d))
        }
        ItemRef::Asset(id) => state.repo.get_asset(id).await?.map(|a| a.world_id),
        ItemRef::Upload(id) => state.uploads.with(id, |s| s.world),
    };
    world.ok_or(AppError::NotFound)
}
