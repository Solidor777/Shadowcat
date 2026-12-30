//! The part of the command list that is added while the server runs: tools with the fields of a
//! built-in entry, each carried out by the provider that declared it. An open browser tab is such
//! a provider. The server never calls one on its own: each call here carries one that a program or
//! a browser made.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex, MutexGuard};

use serde_json::Value;
use uuid::Uuid;

use crate::ws::protocol::TabImage;

use super::{entry, DryRun, Refusal, RunsOn};

/// What a caller is told when the call needs a browser tab and none is open.
const NO_TAB: &str = "Open this world in a browser tab first, then read the tool list again.";

/// The most characters of an entry's name.
const NAME_CHARS: usize = 64;

/// One command that was added while the server runs.
///
/// # Examples
///
/// ```
/// use shadowcat::commands::runtime::RuntimeEntry;
/// use shadowcat::commands::{DryRun, RunsOn};
///
/// let entry = RuntimeEntry {
///     name: "my-module__roll".into(),
///     about: "Rolls on this screen.".into(),
///     input: serde_json::json!({ "type": "object", "properties": {} }),
///     result: None,
///     changes: true,
///     dry_run: DryRun::NotApplicable,
///     runs_on: RunsOn::Tab,
/// };
/// assert!(entry.changes);
/// ```
#[derive(Debug, Clone, PartialEq)]
pub struct RuntimeEntry {
    /// The name a caller uses.
    pub name: String,
    /// What the command does.
    pub about: String,
    /// The JSON Schema of its input.
    pub input: Value,
    /// The JSON Schema of its result, when it declares one.
    pub result: Option<Value>,
    /// Whether it changes or shows something.
    pub changes: bool,
    /// Whether it can be tried without saving.
    pub dry_run: DryRun,
    /// Where it is carried out.
    pub runs_on: RunsOn,
}

/// One call of a command that was added while the server runs.
///
/// # Examples
///
/// ```
/// use shadowcat::commands::runtime::RuntimeCall;
///
/// let call = RuntimeCall {
///     call_id: uuid::Uuid::nil(),
///     user: uuid::Uuid::nil(),
///     world: uuid::Uuid::nil(),
///     name: "my-module__roll".into(),
///     input: serde_json::json!({}),
/// };
/// assert!(call.input.is_object());
/// ```
#[derive(Debug, Clone)]
pub struct RuntimeCall {
    /// The call's own id.
    pub call_id: Uuid,
    /// The user it is for.
    pub user: Uuid,
    /// The world it is for.
    pub world: Uuid,
    /// The command.
    pub name: String,
    /// Its input. For a command of a tab it may name the tab in `tab`.
    pub input: Value,
}

/// What carries out commands that were added while the server runs.
///
/// # Examples
///
/// ```
/// use std::future::Future;
/// use std::pin::Pin;
///
/// use shadowcat::commands::runtime::{CommandProvider, RuntimeAnswer, RuntimeCall};
/// use shadowcat::commands::Refusal;
///
/// struct Echo;
///
/// impl CommandProvider for Echo {
///     fn serves(&self, _user: uuid::Uuid, _world: uuid::Uuid) -> bool {
///         true
///     }
///
///     fn call(
///         &self,
///         call: RuntimeCall,
///     ) -> Pin<Box<dyn Future<Output = Result<RuntimeAnswer, Refusal>> + Send + '_>> {
///         Box::pin(async move { Ok(RuntimeAnswer { value: call.input, image: None }) })
///     }
/// }
/// ```
pub trait CommandProvider: Send + Sync {
    /// Whether `user` in `world` may see and call the provider's commands.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::commands::runtime::CommandProvider;
    ///
    /// fn for_nobody(by: &dyn CommandProvider) -> bool {
    ///     !by.serves(uuid::Uuid::nil(), uuid::Uuid::nil())
    /// }
    /// ```
    fn serves(&self, user: Uuid, world: Uuid) -> bool;

    /// Carries out one call of one of its commands.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::commands::runtime::{CommandProvider, RuntimeAnswer, RuntimeCall};
    /// use shadowcat::commands::Refusal;
    ///
    /// async fn run(
    ///     by: &dyn CommandProvider,
    ///     call: RuntimeCall,
    /// ) -> Result<RuntimeAnswer, Refusal> {
    ///     by.call(call).await
    /// }
    /// ```
    fn call(
        &self,
        call: RuntimeCall,
    ) -> Pin<Box<dyn Future<Output = Result<RuntimeAnswer, Refusal>> + Send + '_>>;

    /// For a browser tab, when it last had focus; `None` for any other provider. Every tab also
    /// carries the built-in commands that run in a tab, and of several tabs the latest one is
    /// called.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::commands::runtime::CommandProvider;
    ///
    /// fn is_a_tab(by: &dyn CommandProvider) -> bool {
    ///     by.focused_at().is_some()
    /// }
    /// ```
    fn focused_at(&self) -> Option<i64> {
        None
    }
}

/// One provider with what it declared.
///
/// # Examples
///
/// ```
/// use shadowcat::commands::runtime::Provided;
///
/// fn names(provided: &Provided) -> Vec<&str> {
///     provided.entries.iter().map(|e| e.name.as_str()).collect()
/// }
/// ```
#[derive(Clone)]
pub struct Provided {
    /// The provider's id; for a tab, the tab's.
    pub provider: Uuid,
    /// Who carries the calls out.
    pub by: Arc<dyn CommandProvider>,
    /// What it declared.
    pub entries: Arc<[RuntimeEntry]>,
}

/// What a provider answers a call with.
///
/// # Examples
///
/// ```
/// use shadowcat::commands::runtime::RuntimeAnswer;
///
/// let answer = RuntimeAnswer { value: serde_json::json!({ "open": true }), image: None };
/// assert!(answer.image.is_none());
/// ```
#[derive(Debug, Clone)]
pub struct RuntimeAnswer {
    /// What it answered; `null` when it answered nothing.
    pub value: Value,
    /// The picture it made, when it made one.
    pub image: Option<TabImage>,
}

/// The commands that were added while the server runs.
///
/// # Examples
///
/// ```
/// use shadowcat::commands::runtime::RuntimeCommands;
///
/// let commands = RuntimeCommands::default();
/// assert!(commands.serving(uuid::Uuid::nil(), uuid::Uuid::nil()).is_empty());
/// ```
#[derive(Default)]
pub struct RuntimeCommands {
    /// Every provider, in the order they first registered.
    providers: Mutex<Vec<Provided>>,
}

impl RuntimeCommands {
    /// Sets the commands of `provider`, in place of those it declared before. An entry with a name
    /// that is not `[a-z0-9_-]{1,64}` or that a built-in entry has is left out; the others are
    /// registered.
    ///
    /// # Errors
    ///
    /// `invalid`, naming every entry that was left out.
    ///
    /// # Examples
    ///
    /// ```no_run
    /// use std::sync::Arc;
    /// use shadowcat::commands::runtime::{CommandProvider, RuntimeCommands};
    ///
    /// fn offer(commands: &RuntimeCommands, by: Arc<dyn CommandProvider>) {
    ///     commands.register(uuid::Uuid::new_v4(), by, Vec::new()).unwrap();
    /// }
    /// ```
    pub fn register(
        &self,
        provider: Uuid,
        by: Arc<dyn CommandProvider>,
        entries: Vec<RuntimeEntry>,
    ) -> Result<(), Refusal> {
        let mut kept: Vec<RuntimeEntry> = Vec::with_capacity(entries.len());
        let mut left_out = Vec::new();
        for declared in entries {
            let name = &declared.name;
            let why = if !well_formed(name) {
                Some("is no name of lower-case letters, digits, _ and -, at most 64")
            } else if entry(name).is_some() {
                Some("is the name of a built-in command")
            } else {
                None
            };
            match why {
                // A name can be as long as a frame; the answer holds only its start.
                Some(why) => {
                    let start: String = name.chars().take(NAME_CHARS).collect();
                    left_out.push(format!("`{start}` {why}"));
                }
                None => kept.push(declared),
            }
        }
        let new = Provided {
            provider,
            by,
            entries: kept.into(),
        };
        let mut providers = self.lock();
        match providers.iter_mut().find(|p| p.provider == provider) {
            Some(old) => *old = new,
            None => providers.push(new),
        }
        drop(providers);
        if left_out.is_empty() {
            return Ok(());
        }
        Err(refused("invalid", &left_out.join("; ")))
    }

    /// Drops everything `provider` declared.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::commands::runtime::RuntimeCommands;
    ///
    /// RuntimeCommands::default().remove(uuid::Uuid::nil());
    /// ```
    pub fn remove(&self, provider: Uuid) {
        self.lock().retain(|p| p.provider != provider);
    }

    /// The providers that serve `user` in `world`, the tab that had focus last first.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::commands::runtime::RuntimeCommands;
    ///
    /// let commands = RuntimeCommands::default();
    /// let none = commands.serving(uuid::Uuid::nil(), uuid::Uuid::nil());
    /// assert!(none.is_empty());
    /// ```
    pub fn serving(&self, user: Uuid, world: Uuid) -> Vec<Provided> {
        let all = self.lock().clone();
        let mut serving: Vec<Provided> = all
            .into_iter()
            .filter(|p| p.by.serves(user, world))
            .collect();
        serving.sort_by_key(|p| std::cmp::Reverse(p.by.focused_at()));
        serving
    }

    /// Who would carry out `call`. It takes `tab` out of the input of a call that goes to a tab.
    ///
    /// # Errors
    ///
    /// `invalid` when the input is no object or `tab` is no id; `no_tab` when the command is not
    /// offered and no tab is open; `not_found` when the named tab is not there; `unknown_tool`
    /// when tabs are open and none has the command.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::commands::runtime::{RuntimeCall, RuntimeCommands};
    ///
    /// let mut call = RuntimeCall {
    ///     call_id: uuid::Uuid::nil(),
    ///     user: uuid::Uuid::nil(),
    ///     world: uuid::Uuid::nil(),
    ///     name: "my-module__roll".into(),
    ///     input: serde_json::json!({}),
    /// };
    /// let refusal = RuntimeCommands::default().find(&mut call).err().unwrap();
    /// assert_eq!(refusal.reason, "no_tab");
    /// ```
    pub fn find(&self, call: &mut RuntimeCall) -> Result<Arc<dyn CommandProvider>, Refusal> {
        let Value::Object(input) = &mut call.input else {
            return Err(refused("invalid", "The input must be an object."));
        };
        let serving = self.serving(call.user, call.world);
        let in_a_tab = entry(&call.name).is_some_and(|e| e.runs_on == RunsOn::Tab);
        let carries = |p: &Provided| {
            (in_a_tab && p.by.focused_at().is_some())
                || p.entries.iter().any(|e| e.name == call.name)
        };
        let any_tab = serving.iter().any(|p| p.by.focused_at().is_some());
        let first = serving.iter().find(|p| carries(p));
        let unknown = || {
            let why = format!("There is no tool called {}.", call.name);
            refused("unknown_tool", &why)
        };
        // A name the server does not know may be a tab's own tool or a misspelling; with no tab
        // open the two cannot be told apart.
        let unoffered = || {
            let why = format!(
                "There is no tool called {} here. A tab's tools are offered only while this world \
                 is open in a browser tab: open it, then read the tool list again.",
                call.name
            );
            refused("no_tab", &why)
        };
        let Some(first) = first else {
            return Err(match any_tab {
                true => unknown(),
                false if entry(&call.name).is_some() => refused("no_tab", NO_TAB),
                false => unoffered(),
            });
        };
        if first.by.focused_at().is_none() {
            return Ok(first.by.clone());
        }
        let Some(tab) = input.remove("tab") else {
            return Ok(first.by.clone());
        };
        let tab = tab.as_str().and_then(|id| Uuid::try_parse(id).ok());
        let tab = tab.ok_or_else(|| refused("invalid", "tab must be the id of a tab."))?;
        let named = serving.iter().find(|p| p.provider == tab && carries(p));
        let named = named.ok_or_else(|| {
            refused(
                "not_found",
                "No tab with that id is open here with this tool.",
            )
        })?;
        Ok(named.by.clone())
    }

    /// Carries out `call` with the provider `find` names.
    ///
    /// # Errors
    ///
    /// Those of `find`, and the provider's refusal.
    ///
    /// # Examples
    ///
    /// ```no_run
    /// use shadowcat::commands::runtime::{RuntimeCall, RuntimeCommands};
    ///
    /// async fn roll(commands: &RuntimeCommands, call: RuntimeCall) {
    ///     let _answer = commands.call(call).await;
    /// }
    /// ```
    pub async fn call(&self, mut call: RuntimeCall) -> Result<RuntimeAnswer, Refusal> {
        let by = self.find(&mut call)?;
        by.call(call).await
    }

    /// The providers.
    fn lock(&self) -> MutexGuard<'_, Vec<Provided>> {
        self.providers.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// Whether `name` is `[a-z0-9_-]{1,64}`.
fn well_formed(name: &str) -> bool {
    let allowed = |c: u8| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_' || c == b'-';
    !name.is_empty() && name.len() <= NAME_CHARS && name.bytes().all(allowed)
}

/// A refusal for `reason` with the sentence `why`.
fn refused(reason: &str, why: &str) -> Refusal {
    Refusal {
        reason: reason.into(),
        detail: Some(why.into()),
    }
}
