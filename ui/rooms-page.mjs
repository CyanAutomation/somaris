import { renderBackButton, renderButton, renderConfirmationPanel, renderEmptyState, renderLinkButton, renderPageHeader, renderRoomManagementCard, } from './components.mjs';
import { escapeHtml } from './escape.mjs';
export function renderRoomsPage({ rooms, editingRoomName, confirmingRoomRemoval }) {
    const header = renderPageHeader({
        title: 'Manage rooms',
        description: 'Rename rooms, see how many blinds each contains, or remove a room. Its blinds will remain enrolled.',
        backMarkup: renderBackButton(),
    });
    const manageableRooms = rooms
        .filter(room => room.name.trim() && room.name.toLowerCase() !== 'unassigned')
        .slice()
        .sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: 'base' }));
    if (!manageableRooms.length) {
        return `${header}${renderEmptyState({
            title: 'No rooms yet',
            description: 'Rooms appear when you assign a blind while adding it or from its details.',
            actionMarkup: renderLinkButton({ label: 'Back to blinds', href: '#home', variant: 'secondary' }),
        })}`;
    }
    const cards = manageableRooms.map(room => {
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
                    message: `${room.blind_count} ${room.blind_count === 1 ? 'blind will' : 'blinds will'} move to Unassigned. Their history will stay with each blind.`,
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
    return `${header}<section class="room-management-list" aria-label="Rooms">${cards}</section>`;
}
