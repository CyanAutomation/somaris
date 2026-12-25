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
    #[serde(default, skip_serializing_if = "RoomPresentation::is_empty")]
    pub presentation: RoomPresentation,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RoomColor {
    Slate,
    Blue,
    Green,
    Amber,
    Rose,
    Violet,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RoomIcon {
    Home,
    Rooms,
    Activity,
    Service,
    Display,
    Bedroom,
    LivingRoom,
    Kitchen,
    Bathroom,
    Office,
    Entryway,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct RoomPresentation {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_order: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<RoomColor>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<RoomIcon>,
}

impl RoomPresentation {
    pub fn is_empty(&self) -> bool {
        self.display_order.is_none() && self.color.is_none() && self.icon.is_none()
    }

    fn merge(&self, incoming: &Self) -> Self {
        Self {
            display_order: incoming.display_order.or(self.display_order),
            color: incoming.color.or(self.color),
            icon: incoming.icon.or(self.icon),
        }
    }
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
            presentation: RoomPresentation::default(),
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

    pub fn set_presentation(
        &mut self,
        id: RoomId,
        presentation: RoomPresentation,
    ) -> Result<Room, RoomError> {
        let room = self.rooms.get_mut(&id).ok_or(RoomError::NotFound)?;
        room.presentation = presentation;
        Ok(room.clone())
    }

    pub fn remove(&mut self, id: RoomId) -> Result<Room, RoomError> {
        self.rooms.remove(&id).ok_or(RoomError::NotFound)
    }

    pub fn list(&self) -> Vec<Room> {
        let mut rooms = self.rooms.values().cloned().collect::<Vec<_>>();
        rooms.sort_by(|left, right| {
            left.presentation
                .display_order
                .map(u32::from)
                .unwrap_or(u32::MAX)
                .cmp(
                    &right
                        .presentation
                        .display_order
                        .map(u32::from)
                        .unwrap_or(u32::MAX),
                )
                .then_with(|| room_key(&left.name).cmp(&room_key(&right.name)))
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
            let presentation = candidate
                .rooms
                .get(&room.id)
                .map(|current| current.presentation.merge(&room.presentation))
                .unwrap_or_else(|| room.presentation.clone());
            candidate.rooms.insert(
                room.id,
                Room {
                    id: room.id,
                    name,
                    presentation,
                },
            );
        }
        *self = candidate;
        Ok(())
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
    use super::{Room, RoomColor, RoomDirectory, RoomError, RoomIcon, RoomId, RoomPresentation};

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
    fn presentation_can_be_replaced_without_changing_room_identity_or_name() {
        let mut rooms = RoomDirectory::new();
        let room = rooms.create("Bedroom").unwrap();
        let updated = rooms
            .set_presentation(
                room.id,
                RoomPresentation {
                    display_order: Some(3),
                    color: Some(RoomColor::Green),
                    icon: Some(RoomIcon::Bedroom),
                },
            )
            .unwrap();
        assert_eq!(updated.id, room.id);
        assert_eq!(updated.name, "Bedroom");
        assert_eq!(updated.presentation.icon, Some(RoomIcon::Bedroom));
        assert_eq!(updated.presentation.color, Some(RoomColor::Green));
        assert_eq!(updated.presentation.display_order, Some(3));
        assert_eq!(
            rooms.set_presentation(RoomId::new(), RoomPresentation::default()),
            Err(RoomError::NotFound)
        );
    }

    #[test]
    fn imported_room_merge_is_validated_before_mutation() {
        let mut rooms = RoomDirectory::new();
        let existing = rooms.create("Office").unwrap();
        let conflicting = Room {
            id: RoomId::new(),
            name: "office".to_owned(),
            presentation: RoomPresentation::default(),
        };
        let additional = Room {
            id: RoomId::new(),
            name: "Guest Room".to_owned(),
            presentation: RoomPresentation::default(),
        };
        assert_eq!(
            rooms.merge_imported(&[additional.clone(), conflicting]),
            Err(RoomError::NameConflict)
        );
        assert_eq!(rooms.list(), vec![existing]);
        rooms
            .merge_imported(std::slice::from_ref(&additional))
            .unwrap();
        assert!(rooms.get(additional.id).is_some());
    }

    #[test]
    fn room_presentation_merges_by_field_and_orders_before_name() {
        let mut rooms = RoomDirectory::new();
        let first = rooms.create("Study").unwrap();
        let second = rooms.create("Bedroom").unwrap();
        let existing_first = Room {
            presentation: RoomPresentation {
                display_order: Some(2),
                color: Some(RoomColor::Blue),
                icon: Some(RoomIcon::Home),
            },
            ..first.clone()
        };
        rooms.merge_imported(&[existing_first]).unwrap();
        rooms
            .merge_imported(&[Room {
                id: first.id,
                name: "Study renamed".into(),
                presentation: RoomPresentation {
                    display_order: Some(0),
                    color: None,
                    icon: None,
                },
            }])
            .unwrap();

        let updated = rooms.get(first.id).unwrap();
        assert_eq!(updated.presentation.display_order, Some(0));
        assert_eq!(updated.presentation.color, Some(RoomColor::Blue));
        assert_eq!(updated.presentation.icon, Some(RoomIcon::Home));
        rooms
            .merge_imported(&[Room {
                id: first.id,
                name: "Study renamed".into(),
                presentation: RoomPresentation::default(),
            }])
            .unwrap();
        assert_eq!(
            rooms.get(first.id).unwrap().presentation,
            RoomPresentation {
                display_order: Some(0),
                color: Some(RoomColor::Blue),
                icon: Some(RoomIcon::Home),
            }
        );
        assert_eq!(
            rooms.list().iter().map(|room| room.id).collect::<Vec<_>>(),
            vec![first.id, second.id]
        );
    }
}
