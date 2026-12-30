//! The agent door: the web address where a program lists the tools of one world and calls them, in the
//! Model Context Protocol.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::sync::Arc;

use axum::extract::Request;
use axum::http::request::Parts;
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use rmcp::model::{
    CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, Implementation,
    ListToolsResult, PaginatedRequestParams, ServerCapabilities, ServerConfig,
};
use rmcp::service::{RequestContext, RoleServer};
use rmcp::transport::streamable_http_server::session::never::NeverSessionManager;
use rmcp::transport::streamable_http_server::{StreamableHttpServerConfig, StreamableHttpService};
use rmcp::{ErrorData, ServerHandler};
use serde_json::Value;

use crate::agent::session::AgentSession;
use crate::agent::tools;
use crate::http::error::AppError;
use crate::http::AppState;
use crate::ws::conn::WS_MAX_MESSAGE_BYTES;

/// What a program is told when it connects.
const INSTRUCTIONS: &str = "\
These tools read and change one world of a virtual tabletop. You act as the GM who made your key.
- Read before you write. An update names each field by its path and carries the old value beside the \
new one; the server refuses it with `conflict` when someone has changed the field since.
- To see what a call would do without doing it, set `dry_run` where the tool has it.
- The answer of a change lists what was saved, with the number of each change. Use events_wait with the \
last number you know to follow what others do.
- Before risky work made of many calls, make a checkpoint with backup_create, and put it back with \
backup_restore when the work went wrong.
- A browser tab's tools are offered only while this world is open in that tab. The list changes without \
notice: after you open the world, or switch a module on, read the tool list again.
- A long answer is cut. Its last line says how to read the rest with read_rest.";

/// Serves the protocol for every world. It holds nothing between two requests: the program behind a
/// request is in the request.
#[derive(Clone)]
pub(crate) struct Door {
    /// The program's shared state.
    state: AppState,
}

/// The service behind the door's route.
///
/// Any host name is accepted, because players reach a server at home by whatever address it has. The
/// library's check of the name guards servers that trust everyone who reaches them; here the key is
/// what lets a program in, and no web page has it.
pub(crate) fn service(state: AppState) -> StreamableHttpService<Door, NeverSessionManager> {
    let config = StreamableHttpServerConfig::default()
        .disable_allowed_hosts()
        .with_legacy_session_mode(false)
        .with_json_response(true)
        .with_max_request_body_bytes(WS_MAX_MESSAGE_BYTES);
    let door = move || {
        Ok(Door {
            state: state.clone(),
        })
    };
    StreamableHttpService::new(door, Arc::default(), config)
}

/// Refuses a request that came in without a key. A login cookie does not count here: a browser sends
/// it along with a request that any web page makes.
pub(crate) async fn programs_only(req: Request, next: Next) -> Response {
    if req.extensions().get::<Arc<AgentSession>>().is_none() {
        return AppError::Unauthorized.into_response();
    }
    next.run(req).await
}

/// The session of the program behind a request.
fn session_of(context: &RequestContext<RoleServer>) -> Result<&Arc<AgentSession>, ErrorData> {
    context
        .extensions
        .get::<Parts>()
        .and_then(|parts| parts.extensions.get::<Arc<AgentSession>>())
        .ok_or_else(|| ErrorData::internal_error("no session", None))
}

impl ServerHandler for Door {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("shadowcat", env!("CARGO_PKG_VERSION")))
            .with_instructions(INSTRUCTIONS)
    }

    async fn list_tools(
        &self,
        _: Option<PaginatedRequestParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        let session = session_of(&context)?;
        Ok(ListToolsResult::with_all_items(tools::list(
            &self.state,
            session,
        )))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        let session = session_of(&context)?;
        let input = Value::Object(request.arguments.unwrap_or_default());
        let answer = match tools::answer(&self.state, session, &request.name, input).await {
            Ok((text, image)) => {
                let image = image.map(|i| ContentBlock::image(i.data, i.mime_type));
                CallToolResult::success(
                    [ContentBlock::text(text)]
                        .into_iter()
                        .chain(image)
                        .collect(),
                )
            }
            Err(refusal) => {
                let text = serde_json::to_string(&refusal).unwrap_or(refusal.reason);
                CallToolResult::error(vec![ContentBlock::text(text)])
            }
        };
        Ok(answer.into())
    }
}
