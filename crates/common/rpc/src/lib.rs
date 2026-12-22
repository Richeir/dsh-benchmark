//! Transport-agnostic command router.
//!
//! The frontend sends `{ cmd, payload }` through a single host command. Each
//! desktop host registers typed handlers here, so the same command surface can
//! later be served by a CLI, a test harness, or a remote host.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;

pub type BoxFuture<T> = Pin<Box<dyn Future<Output = T> + Send + 'static>>;

type HandlerFn<Ctx> = Box<
    dyn Fn(Ctx, serde_json::Value) -> BoxFuture<Result<serde_json::Value, RpcError>> + Send + Sync,
>;

#[derive(Debug, Clone, Serialize, Deserialize, thiserror::Error)]
#[error("{code}: {message}")]
pub struct RpcError {
    pub code: String,
    pub message: String,
    /// Optional structured context for the frontend (e.g. field-level errors).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub details: Option<serde_json::Value>,
    /// Whether the caller may safely retry the same command.
    #[serde(default)]
    pub retryable: bool,
}

impl RpcError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            details: None,
            retryable: false,
        }
    }

    pub fn with_details(mut self, details: serde_json::Value) -> Self {
        self.details = Some(details);
        self
    }

    pub fn with_retryable(mut self, retryable: bool) -> Self {
        self.retryable = retryable;
        self
    }
}

impl From<serde_json::Error> for RpcError {
    fn from(error: serde_json::Error) -> Self {
        Self::new("invalid_payload", error.to_string())
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RpcRequest {
    pub cmd: String,
    #[serde(default)]
    pub payload: serde_json::Value,
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum RpcResponse {
    Success { payload: serde_json::Value },
    Error { error: RpcError },
}

pub struct RpcRouter<Ctx> {
    handlers: HashMap<&'static str, HandlerFn<Ctx>>,
}

impl<Ctx: Clone> Default for RpcRouter<Ctx> {
    fn default() -> Self {
        Self::new()
    }
}

impl<Ctx: Clone> RpcRouter<Ctx> {
    pub fn new() -> Self {
        Self {
            handlers: HashMap::new(),
        }
    }

    pub fn register(&mut self, cmd: &'static str, handler: HandlerFn<Ctx>) {
        self.handlers.insert(cmd, handler);
    }

    pub async fn dispatch(
        &self,
        cmd: &str,
        payload: serde_json::Value,
        ctx: &Ctx,
    ) -> Result<serde_json::Value, RpcError> {
        let handler = self
            .handlers
            .get(cmd)
            .ok_or_else(|| RpcError::new("unknown_command", format!("unknown command: {cmd}")))?;

        handler(ctx.clone(), payload).await
    }

    pub async fn handle(&self, request: RpcRequest, ctx: &Ctx) -> RpcResponse {
        match self.dispatch(&request.cmd, request.payload, ctx).await {
            Ok(payload) => RpcResponse::Success { payload },
            Err(error) => RpcResponse::Error { error },
        }
    }

    pub fn commands(&self) -> Vec<&'static str> {
        self.handlers.keys().copied().collect()
    }
}

/// Wrap an async handler into the type-erased router representation.
///
/// The handler must be `async fn(Ctx, Req) -> Result<Res, E>` where
/// `Req: DeserializeOwned`, `Res: Serialize`, and `E: Into<RpcError>` so the
/// use-case error keeps its structured code, message, and retryability.
#[macro_export]
macro_rules! rpc_handler_async {
    ($handler:expr) => {
        Box::new(
            |ctx, payload| -> $crate::BoxFuture<Result<serde_json::Value, $crate::RpcError>> {
                Box::pin(async move {
                    let request =
                        serde_json::from_value(payload).map_err($crate::RpcError::from)?;
                    let response =
                        $handler(ctx, request).await.map_err($crate::RpcError::from)?;
                    serde_json::to_value(response).map_err($crate::RpcError::from)
                })
            },
        )
    };
}
