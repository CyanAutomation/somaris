import { renderBackButton, renderButton, renderChoiceField, renderConfirmationPanel, renderEmptyState, renderNumberField, renderPageHeader, renderRoomBlindList, renderRoomIconPicker, renderRoomManagementCard, renderTextField, } from './components.mjs';
import { escapeHtml } from './escape.mjs';
export function renderRoomsPage({ rooms, devices = [], editingRoomName, editingRoomPresentationId = null, confirmingRoomRemoval, creatingRoom = false, selectedRoomName = null, mobileMode = false, batchMarkupForRoom }) {
    const createAction = renderButton({ label: 'Create room', action: 'room-create', variant: 'secondary' });
    const header = renderPageHeader({
        title: 'Rooms',
        description: 'Create rooms independently, then assign blinds to them.',
        backMarkup: renderBackButton(),
        actionsMarkup: createAction,
    });
    const manageableRooms = rooms
        .filter(room => room.name.trim() && room.name.toLowerCase() !== 'unassigned')
        .slice()
        .sort((left, right) => {
        const leftOrder = left.presentation?.display_order;
        const rightOrder = right.presentation?.display_order;
        if (leftOrder !== undefined && rightOrder === undefined)
            return -1;
        if (leftOrder === undefined && rightOrder !== undefined)
            return 1;
        if (leftOrder !== undefined && rightOrder !== undefined && leftOrder !== rightOrder)
            return leftOrder - rightOrder;
        return left.name.localeCompare(right.name, undefined, { sensitivity: 'base' });
    });
    const createForm = creatingRoom ? renderRoomCreateForm() : '';
    if (!manageableRooms.length && !creatingRoom) {
        return `${header}${renderEmptyState({
            title: 'No rooms yet',
            description: 'Create your first room. You can assign blinds at any time.',
            actionMarkup: renderButton({ label: 'Create room', action: 'room-create', variant: 'secondary' }),
        })}`;
    }
    const visibleRooms = mobileMode && selectedRoomName
        ? manageableRooms.filter(room => room.name === selectedRoomName)
        : mobileMode ? manageableRooms.slice(0, 1) : manageableRooms;
    const cards = (creatingRoom ? [] : visibleRooms)
        .map(room => renderRoomCard(room, devices, editingRoomName, editingRoomPresentationId, confirmingRoomRemoval, batchMarkupForRoom))
        .join('');
    const roomPicker = mobileMode && !creatingRoom && manageableRooms.length > 1 ? renderChoiceField({
        id: 'mobile-room-picker', label: 'Choose a room', name: 'room', selectedValue: visibleRooms[0]?.name || '',
        options: manageableRooms.map(room => ({ value: room.name, label: `${room.name} · ${room.blind_count} ${room.blind_count === 1 ? 'blind' : 'blinds'}` })),
        dataAttribute: 'data-mobile-room-picker',
    }) : '';
    const roomList = cards ? `<section class="room-management-list" aria-label="Rooms">${cards}</section>` : '';
    return `${header}${roomPicker}${createForm}${roomList}`;
}
const roomColorOptions = [
    { value: '', label: 'No color' },
    { value: 'slate', label: 'Slate' },
    { value: 'blue', label: 'Blue' },
    { value: 'green', label: 'Green' },
    { value: 'amber', label: 'Amber' },
    { value: 'rose', label: 'Rose' },
    { value: 'violet', label: 'Violet' },
];
function renderRoomCard(room, devices, editingRoomName, editingPresentationId, confirmingRoomRemoval, batchMarkupForRoom) {
    const identifier = room.id || room.name;
    const encoded = encodeURIComponent(identifier);
    const editing = editingRoomName === identifier;
    const editingPresentation = editingPresentationId === identifier;
    const confirming = confirmingRoomRemoval === identifier;
    const assignedBlinds = devices
        .filter(device => room.id ? device.room_id === room.id : device.room === room.name)
        .map(device => device.label);
    return renderRoomManagementCard({
        name: room.name,
        blindCount: room.blind_count,
        presentation: room.presentation,
        actionsMarkup: renderRoomActions(encoded, editing || editingPresentation || confirming),
        managementMarkup: `${!editing && !editingPresentation && !confirming && room.id ? batchMarkupForRoom?.(room.id) || '' : ''}${renderRoomEditor(room, encoded, editing, editingPresentation, confirming)}${renderRoomBlindList({ roomName: room.name, labels: assignedBlinds })}`,
    });
}
function renderRoomActions(encoded, editing) {
    if (editing)
        return '';
    return `${renderButton({ label: 'Rename room', action: `room-rename:${encoded}`, variant: 'secondary' })}${renderButton({ label: 'Edit appearance', action: `room-appearance:${encoded}`, variant: 'secondary' })}${renderButton({ label: 'Remove room', action: `room-remove:${encoded}`, variant: 'secondary room-remove-button', icon: 'trash' })}`;
}
function renderRoomEditor(room, encoded, editing, editingPresentation, confirming) {
    if (editing)
        return renderRoomRenameEditor(room, encoded);
    if (editingPresentation)
        return renderRoomAppearanceEditor(room, encoded);
    if (confirming)
        return renderRoomRemovalConfirmation(room, encoded);
    return '';
}
function renderRoomRenameEditor(room, encoded) {
    const inputId = `room-name-${encoded}`;
    return `<form class="room-management-card__editor" data-room-rename="${escapeHtml(encoded)}" novalidate>${renderTextField({ id: inputId, name: 'name', label: 'Room name', required: true, maxLength: 40, value: room.name, dataAttribute: 'data-room-name-input', validation: { errorId: `${inputId}-error`, dataAttribute: 'data-room-name-error' } })}<div class="room-management-card__editor-actions">${renderButton({ label: 'Cancel', action: `room-edit-cancel:${encoded}`, variant: 'secondary' })}${renderButton({ label: 'Save room', type: 'submit' })}</div></form>`;
}
function renderRoomAppearanceEditor(room, encoded) {
    return `<form class="room-management-card__editor room-appearance-editor" data-room-presentation="${escapeHtml(encoded)}" novalidate>${renderRoomIconPicker({ name: 'icon', selectedValue: room.presentation?.icon || '' })}${renderChoiceField({ id: `room-color-${encoded}`, label: 'Room color', name: 'color', selectedValue: room.presentation?.color || '', dataAttribute: 'data-room-color-choice', options: roomColorOptions })}${renderNumberField({ id: `room-order-${encoded}`, name: 'display_order', label: 'Display order', value: room.presentation?.display_order, min: 0, max: 65535, dataAttribute: 'data-room-order', hint: 'Lower numbers appear first. Leave blank for automatic order.' })}<div class="room-management-card__editor-actions">${renderButton({ label: 'Cancel', action: `room-appearance-cancel:${encoded}`, variant: 'secondary' })}${renderButton({ label: 'Save appearance', type: 'submit' })}</div></form>`;
}
function renderRoomRemovalConfirmation(room, encoded) {
    return renderConfirmationPanel({
        title: `Remove ${room.name}?`,
        message: room.blind_count === 1
            ? '1 blind will move to Unassigned. Its history stays with the blind.'
            : `${room.blind_count} blinds will move to Unassigned. Their history stays with each blind.`,
        confirmLabel: 'Remove room',
        confirmAction: `room-remove-confirm:${encoded}`,
        cancelAction: `room-remove-cancel:${encoded}`,
    });
}
function renderRoomCreateForm() {
    const field = renderTextField({
        id: 'room-create-name',
        name: 'room_name',
        label: 'New room name',
        maxLength: 40,
        hint: 'You can assign blinds to this room at any time.',
        dataAttribute: 'data-room-create-name',
        validation: { errorId: 'room-create-error', dataAttribute: 'data-room-create-error' },
    });
    return `<section class="panel room-create-panel"><h2>Create a room</h2><form data-room-create novalidate>${field}<div class="room-create-actions">${renderButton({ label: 'Cancel', action: 'room-create-cancel', variant: 'secondary' })}${renderButton({ label: 'Create room', type: 'submit' })}</div></form></section>`;
}
