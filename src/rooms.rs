use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use thiserror::Error;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(transparent)]
pub struct RoomId(Uuid);

impl RoomId {
    pub fn new() -> Self {
        Self(Uuid::new_v4())
    }

    pub fn parse(value: &str) -> Option<Self> {
        Uuid::parse_str(value).ok().map(Self)
    }
}

impl Default for RoomId {
    fn default() -> Self {
        Self::new()
    }
}

impl std::fmt::Display for RoomId {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.0.fmt(formatter)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Room {
    pub id: RoomId,
    pub name: String,
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum RoomError {
    #[error("room names must contain 1 to 40 characters and cannot be named Unassigned")]
    InvalidName,
    #[error("a room with that name already exists")]
    NameConflict,
    #[error("room was not found")]
    NotFound,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct RoomDirectory {
    rooms: HashMap<RoomId, Room>,
}

impl RoomDirectory {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn create(&mut self, name: &str) -> Result<Room, RoomError> {
        let name = validate_room_name(name)?;
        if self.find_by_name(&name).is_some() {
            return Err(RoomError::NameConflict);
        }
        let room = Room {
            id: RoomId::new(),
            name,
        };
        self.rooms.insert(room.id, room.clone());
        Ok(room)
    }

    pub fn get_or_create(&mut self, name: &str) -> Result<Room, RoomError> {
        let name = validate_room_name(name)?;
        if let Some(room) = self.find_by_name(&name) {
            return Ok(room.clone());
        }
        self.create(&name)
    }

    pub fn get(&self, id: RoomId) -> Option<&Room> {
        self.rooms.get(&id)
    }

    pub fn find_by_name(&self, name: &str) -> Option<&Room> {
        let key = room_key(name);
        self.rooms.values().find(|room| room_key(&room.name) == key)
    }

    pub fn rename(&mut self, id: RoomId, name: &str) -> Result<Room, RoomError> {
        let name = validate_room_name(name)?;
        if self
            .find_by_name(&name)
            .is_some_and(|existing| existing.id != id)
        {
            return Err(RoomError::NameConflict);
        }
        let room = self.rooms.get_mut(&id).ok_or(RoomError::NotFound)?;
        room.name = name;
        Ok(room.clone())
    }

    pub fn remove(&mut self, id: RoomId) -> Result<Room, RoomError> {
        self.rooms.remove(&id).ok_or(RoomError::NotFound)
    }

    pub fn list(&self) -> Vec<Room> {
        let mut rooms = self.rooms.values().cloned().collect::<Vec<_>>();
        rooms.sort_by(|left, right| {
            room_key(&left.name)
                .cmp(&room_key(&right.name))
                .then_with(|| left.name.cmp(&right.name))
        });
        rooms
    }

    /// Merge room records by stable ID without deleting rooms omitted by an import.
    /// The candidate is validated in full before this directory is changed.
    pub fn merge_imported(&mut self, imported: &[Room]) -> Result<(), RoomError> {
        let mut candidate = self.clone();
        for room in imported {
            let name = validate_room_name(&room.name)?;
            if candidate
                .find_by_name(&name)
                .is_some_and(|existing| existing.id != room.id)
            {
                return Err(RoomError::NameConflict);
            }
            candidate.rooms.insert(room.id, Room { id: room.id, name });
        }
        *self = candidate;
        Ok(())
    }

    pub fn migrate_legacy_names<I>(
        &mut self,
        names: I,
    ) -> Result<HashMap<String, RoomId>, RoomError>
    where
        I: IntoIterator<Item = String>,
    {
        let mut migrated = HashMap::new();
        for name in names {
            let name = validate_room_name(&name)?;
            let room = self.get_or_create(&name)?;
            migrated.insert(room_key(&name), room.id);
        }
        Ok(migrated)
    }
}

pub fn validate_room_name(room: &str) -> Result<String, RoomError> {
    let room = room.trim();
    if room.is_empty() || room.chars().count() > 40 || room.eq_ignore_ascii_case("unassigned") {
        return Err(RoomError::InvalidName);
    }
    Ok(room.to_owned())
}

pub fn room_key(room: &str) -> String {
    room.to_lowercase()
}

#[cfg(test)]
mod tests {
    use super::{Room, RoomDirectory, RoomError, RoomId};

    #[test]
    fn creates_empty_rooms_with_stable_ids_and_case_insensitive_names() {
        let mut rooms = RoomDirectory::new();
        let created = rooms.create("  Nursery  ").unwrap();
        assert_eq!(created.name, "Nursery");
        assert_eq!(rooms.get(created.id), Some(&created));
        assert_eq!(rooms.get_or_create("nursery").unwrap(), created);
        assert_eq!(rooms.create("NURSERY"), Err(RoomError::NameConflict));
    }

    #[test]
    fn renaming_changes_the_room_record_and_rejects_conflicts() {
        let mut rooms = RoomDirectory::new();
        let first = rooms.create("Study").unwrap();
        let second = rooms.create("Bedroom").unwrap();
        let renamed = rooms.rename(first.id, "Office").unwrap();
        assert_eq!(renamed.id, first.id);
        assert_eq!(renamed.name, "Office");
        assert_eq!(
            rooms.rename(first.id, &second.name),
            Err(RoomError::NameConflict)
        );
    }

    #[test]
    fn imported_room_merge_is_validated_before_mutation() {
        let mut rooms = RoomDirectory::new();
        let existing = rooms.create("Office").unwrap();
        let conflicting = Room {
            id: RoomId::new(),
            name: "office".to_owned(),
        };
        let additional = Room {
            id: RoomId::new(),
            name: "Guest Room".to_owned(),
        };
        assert_eq!(
            rooms.merge_imported(&[additional.clone(), conflicting]),
            Err(RoomError::NameConflict)
        );
        assert_eq!(rooms.list(), vec![existing]);
        rooms.merge_imported(&[additional.clone()]).unwrap();
        assert!(rooms.get(additional.id).is_some());
    }
}
