// base-fill-events.js — the two page events of Ori's own question about filling
// in a Base's songs, asked for by a plugin page (page-asks-to-learn, the
// `home.fill` screen). The surface host asks for the question with the first,
// once the server has said there is something to ask; base-fill-screen.js
// shows it and says with the second that the person closed it, so the page
// that asked is told it is in view again. They are their own module so the
// host does not load the question with every workspace page.

// detail: { workspaceId }
export const OPEN_FILL_EVENT = 'ori:open-base-fill';
export const FILL_CLOSED_EVENT = 'ori:base-fill-closed';
