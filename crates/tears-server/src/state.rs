//! Server-wide state shared by every connection.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use tokio::sync::broadcast;

use crate::Config;
use crate::world::{self, World};

/// The authoritative position and orientation of a player.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PlayerPose {
    /// Position in world coordinates.
    pub position: (f64, f64, f64),
    /// Yaw in degrees.
    pub yaw: f32,
    /// Pitch in degrees.
    pub pitch: f32,
    /// Whether the client reports the player on the ground.
    pub on_ground: bool,
}

impl Default for PlayerPose {
    fn default() -> Self {
        Self { position: (0.5, -60.0, 0.5), yaw: 0.0, pitch: 0.0, on_ground: false }
    }
}

/// A player who has joined the server.
#[derive(Debug)]
pub struct Player {
    /// Entity id assigned at join.
    pub entity: i32,
    /// Offline-mode UUID.
    pub uuid: [u8; 16],
    /// Username.
    pub name: String,
    pose: Mutex<PlayerPose>,
    ready: AtomicBool,
}

impl Player {
    /// Creates a player at the server spawn point, not yet ready for world entities.
    #[must_use]
    pub fn new(entity: i32, uuid: [u8; 16], name: String) -> Self {
        Self {
            entity,
            uuid,
            name,
            pose: Mutex::new(PlayerPose::default()),
            ready: AtomicBool::new(false),
        }
    }

    /// Returns the most recently accepted pose.
    #[must_use]
    pub fn pose(&self) -> PlayerPose {
        *self.pose.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Whether the login/configuration sequence has completed and the player is in play.
    #[must_use]
    pub fn is_ready(&self) -> bool {
        self.ready.load(Ordering::Acquire)
    }

    fn set_pose(&self, pose: PlayerPose) {
        *self.pose.lock().unwrap_or_else(PoisonError::into_inner) = pose;
    }
}

/// Something every connected player may need to hear about.
#[derive(Debug, Clone)]
pub enum Event {
    /// A player joined and should appear in the player list.
    Join(Arc<Player>),
    /// A player completed configuration and can appear as a world entity.
    Ready(Arc<Player>),
    /// A player's validated pose changed.
    Move {
        /// Player whose accepted pose changed.
        player: Arc<Player>,
        /// Updated authoritative pose.
        pose: PlayerPose,
    },
    /// A player left the server.
    Leave(Arc<Player>),
    /// A chat line, already formatted for display.
    Chat(Arc<str>),
    /// A block changed. `origin` is the entity id of the player who caused it.
    Block {
        /// Entity id of the player who made the edit.
        origin: i32,
        /// Block X.
        x: i32,
        /// Block Y.
        y: i32,
        /// Block Z.
        z: i32,
        /// New block state id.
        state: u16,
    },
}

/// State shared by all connections.
#[derive(Debug)]
pub struct Shared {
    /// Server settings.
    pub config: Config,
    /// Players currently reserved or in the play state (for the player cap).
    pub online: AtomicUsize,
    /// The light data that ends every chunk packet.
    pub light_tail: Vec<u8>,
    world: Mutex<World>,
    /// Source of entity ids.
    pub next_entity: AtomicUsize,
    players: Mutex<Vec<Arc<Player>>>,
    events: broadcast::Sender<Event>,
}

impl Shared {
    /// Builds shared state, encoding the flat chunk once.
    #[must_use]
    pub fn new(config: Config) -> Arc<Self> {
        let (events, _) = broadcast::channel(256);
        Arc::new(Self {
            config,
            online: AtomicUsize::new(0),
            light_tail: world::light_tail(),
            world: Mutex::new(World::new()),
            next_entity: AtomicUsize::new(1),
            players: Mutex::new(Vec::new()),
            events,
        })
    }

    /// Locks the world. Keep the guard short: no `.await` while holding it.
    pub fn world(&self) -> MutexGuard<'_, World> {
        // Edits are applied atomically per block, so a poisoned lock is still consistent.
        self.world.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn players(&self) -> MutexGuard<'_, Vec<Arc<Player>>> {
        // A panic while holding this lock cannot leave the list half-updated.
        self.players.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Subscribes to events. Do this *before* [`Shared::add_player`] so no join is missed.
    #[must_use]
    pub fn subscribe(&self) -> broadcast::Receiver<Event> {
        self.events.subscribe()
    }

    /// Returns a point-in-time roster snapshot.
    #[must_use]
    pub fn players_snapshot(&self) -> Vec<Arc<Player>> {
        self.players().clone()
    }

    /// Registers `player`, announces the join, and returns everyone online (including them).
    ///
    /// Returns `None`, changing nothing, if a player with the same UUID is already online.
    pub fn add_player(&self, player: Arc<Player>) -> Option<Vec<Arc<Player>>> {
        let mut list = self.players();
        if list.iter().any(|p| p.uuid == player.uuid) {
            return None;
        }
        list.push(Arc::clone(&player));
        let snapshot = list.clone();
        // Publish while holding the roster lock so concurrent join/leave events keep roster order.
        let _ = self.events.send(Event::Join(player));
        Some(snapshot)
    }

    /// Marks a registered player ready for world entity visibility.
    pub fn mark_player_ready(&self, player: &Arc<Player>) -> bool {
        let list = self.players();
        if !list.iter().any(|p| p.uuid == player.uuid) {
            return false;
        }
        player.ready.store(true, Ordering::Release);
        let _ = self.events.send(Event::Ready(Arc::clone(player)));
        true
    }

    /// Stores and broadcasts a validated pose for a registered player.
    pub fn update_player_pose(&self, player: &Arc<Player>, pose: PlayerPose) {
        let list = self.players();
        if !player.is_ready() || !list.iter().any(|p| p.uuid == player.uuid) {
            return;
        }
        player.set_pose(pose);
        let _ = self.events.send(Event::Move { player: Arc::clone(player), pose });
    }

    /// Removes a player and announces that they left.
    pub fn remove_player(&self, uuid: [u8; 16]) {
        let mut list = self.players();
        if let Some(index) = list.iter().position(|p| p.uuid == uuid) {
            let player = list.remove(index);
            let _ = self.events.send(Event::Leave(player));
        }
    }

    /// Sends a chat line to everyone.
    pub fn broadcast_chat(&self, line: &str) {
        let _ = self.events.send(Event::Chat(line.into()));
    }

    /// Tells every connection that a block changed.
    pub fn announce_block(&self, origin: i32, x: i32, y: i32, z: i32, state: u16) {
        let _ = self.events.send(Event::Block { origin, x, y, z, state });
    }

    /// Number of players in the play state.
    #[must_use]
    pub fn player_count(&self) -> usize {
        self.players().len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn player(n: u8) -> Arc<Player> {
        Arc::new(Player::new(i32::from(n), [n; 16], format!("p{n}")))
    }

    #[test]
    fn join_leave_and_snapshot() {
        let s = Shared::new(Config::default());
        let mut rx = s.subscribe();
        let snap = s.add_player(player(1)).unwrap();
        assert_eq!(snap.len(), 1);
        let snap = s.add_player(player(2)).unwrap();
        assert_eq!(snap.len(), 2);
        assert_eq!(s.player_count(), 2);
        assert!(s.add_player(player(2)).is_none(), "duplicate uuid");
        s.remove_player([1; 16]);
        assert_eq!(s.player_count(), 1);
        assert!(matches!(rx.try_recv(), Ok(Event::Join(p)) if p.entity == 1));
        assert!(matches!(rx.try_recv(), Ok(Event::Join(p)) if p.entity == 2));
        assert!(matches!(rx.try_recv(), Ok(Event::Leave(p)) if p.uuid == [1; 16]));
        assert!(rx.try_recv().is_err(), "removing an absent player emits no second leave");
    }

    #[test]
    fn ready_and_pose_changes_are_broadcast() {
        let s = Shared::new(Config::default());
        let mut rx = s.subscribe();
        let p = player(1);
        s.add_player(Arc::clone(&p)).unwrap();
        assert!(matches!(rx.try_recv(), Ok(Event::Join(_))));
        assert!(s.mark_player_ready(&p));
        assert!(matches!(rx.try_recv(), Ok(Event::Ready(player)) if player.entity == 1));

        let pose =
            PlayerPose { position: (4.0, 5.0, 6.0), yaw: 90.0, pitch: 10.0, on_ground: true };
        s.update_player_pose(&p, pose);
        assert_eq!(p.pose(), pose);
        assert!(
            matches!(rx.try_recv(), Ok(Event::Move { player, pose: moved }) if player.entity == 1 && moved == pose)
        );
    }

    #[test]
    fn chat_reaches_subscribers() {
        let s = Shared::new(Config::default());
        let mut rx = s.subscribe();
        s.broadcast_chat("<a> hi");
        assert!(matches!(rx.try_recv(), Ok(Event::Chat(m)) if &*m == "<a> hi"));
    }
}
