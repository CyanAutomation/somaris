import { renderBackButton, renderButton, renderChoiceField, renderConfirmationPanel, renderEmptyState, renderLinkButton, renderPageHeader, renderRoomManagementCard, renderTextField, } from './components.mjs';
import { escapeHtml } from './escape.mjs';
export function renderRoomsPage({ rooms, devices = [], editingRoomName, confirmingRoomRemoval, creatingRoom = false, selectedRoomName = null, mobileMode = false }) {
    const createAction = renderButton({ label: 'Create room', action: 'room-create', variant: 'secondary' });
    const header = renderPageHeader({
        title: 'Rooms',
        description: 'Create a room by assigning a blind, or manage the rooms already in use.',
        backMarkup: renderBackButton(),
        actionsMarkup: createAction,
    });
    const manageableRooms = rooms
        .filter(room => room.name.trim() && room.name.toLowerCase() !== 'unassigned')
        .slice()
        .sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: 'base' }));
    const createForm = creatingRoom ? renderRoomCreateForm(devices) : '';
    if (!manageableRooms.length && !creatingRoom) {
        return `${header}${renderEmptyState({
            title: 'No rooms yet',
            description: devices.length ? 'Create a room by assigning one of your blinds.' : 'Add a blind before creating a room.',
            actionMarkup: renderLinkButton({ label: 'Back to blinds', href: '#home', variant: 'secondary' }),
        })}`;
    }
    const visibleRooms = mobileMode && selectedRoomName
        ? manageableRooms.filter(room => room.name === selectedRoomName)
        : mobileMode ? manageableRooms.slice(0, 1) : manageableRooms;
    const cards = (creatingRoom ? [] : visibleRooms).map(room => {
        const encoded = encodeURIComponent(room.name);
        const editing = editingRoomName === room.name;
        const confirming = confirmingRoomRemoval === room.name;
        const actionsMarkup = editing || confirming ? '' : `${renderButton({
            label: 'Rename room',
            action: `room-rename:${encoded}`,
            variant: 'secondary',
        })}${renderButton({
            label: 'Remove room',
            action: `room-remove:${encoded}`,
            variant: 'danger',
            icon: 'trash',
        })}`;
        const inputId = `room-name-${encoded}`;
        const errorId = `${inputId}-error`;
        const managementMarkup = editing
            ? `<form class="room-management-card__editor" data-room-rename="${escapeHtml(encoded)}" novalidate><label class="field" for="${escapeHtml(inputId)}">Room name<input id="${escapeHtml(inputId)}" name="name" maxlength="40" required value="${escapeHtml(room.name)}" data-room-name-input aria-invalid="false" aria-describedby="${escapeHtml(errorId)}"><span id="${escapeHtml(errorId)}" class="field-error" data-room-name-error hidden role="alert"></span></label><div class="room-management-card__editor-actions">${renderButton({ label: 'Cancel', action: `room-edit-cancel:${encoded}`, variant: 'secondary' })}${renderButton({ label: 'Save room', type: 'submit' })}</div></form>`
            : confirming
                ? renderConfirmationPanel({
                    title: `Remove ${room.name}?`,
                    message: room.blind_count === 1
                        ? '1 blind will move to Unassigned. Its history stays with the blind.'
                        : `${room.blind_count} blinds will move to Unassigned. Their history stays with each blind.`,
                    confirmLabel: 'Remove room',
                    confirmAction: `room-remove-confirm:${encoded}`,
                    cancelAction: `room-remove-cancel:${encoded}`,
                })
                : '';
        return renderRoomManagementCard({
            name: room.name,
            blindCount: room.blind_count,
            actionsMarkup,
            managementMarkup,
        });
    }).join('');
    const roomPicker = mobileMode && manageableRooms.length > 1 ? renderChoiceField({
        id: 'mobile-room-picker', label: 'Choose a room', name: 'room', selectedValue: visibleRooms[0]?.name || '',
        options: manageableRooms.map(room => ({ value: room.name, label: `${room.name} · ${room.blind_count} ${room.blind_count === 1 ? 'blind' : 'blinds'}` })),
        dataAttribute: 'data-mobile-room-picker',
    }) : '';
    const roomList = cards ? `<section class="room-management-list" aria-label="Rooms">${cards}</section>` : '';
    return `${header}${roomPicker}${createForm}${roomList}`;
}
function renderRoomCreateForm(devices) {
    if (!devices.length)
        return `<section class="panel room-create-empty"><h2>Create a room</h2><p>Add a blind before creating a room.</p>${renderLinkButton({ label: 'Add a blind', href: '#add', variant: 'secondary' })}${renderButton({ label: 'Cancel', action: 'room-create-cancel', variant: 'quiet' })}</section>`;
    const options = [{ value: '', label: 'Choose a blind' }, ...devices.map(device => ({ value: device.id, label: `${device.label} · ${device.room || 'Unassigned'}` }))];
    const field = renderTextField({ id: 'room-create-name', name: 'room_name', label: 'New room name', maxLength: 40, hint: 'The selected blind will be assigned to this room.' })
        .replace('<input ', '<input data-room-create-name aria-invalid="false" ')
        .replace('</label>', '<span id="room-create-error" class="field-error" data-room-create-error hidden role="alert"></span></label>');
    return `<section class="panel room-create-panel"><h2>Create a room</h2><form data-room-create novalidate><div class="room-create-device-field">${renderChoiceField({ id: 'room-create-device', label: 'Blind to assign', name: 'device_id', options, selectedValue: '', dataAttribute: 'data-room-create-device', required: true })}<span id="room-create-device-error" class="field-error" data-room-create-device-error hidden role="alert"></span></div>${field}<div class="room-create-actions">${renderButton({ label: 'Cancel', action: 'room-create-cancel', variant: 'secondary' })}${renderButton({ label: 'Create room', type: 'submit' })}</div></form></section>`;
}
