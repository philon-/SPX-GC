// Test helper: reading rundown items and the messages they cause.

// A socket message that plays an item on air (not its preview).
const isPlay = (message) => message.spxcmd === 'playTemplate' && message.playmode !== 'preview';

// The item of `rundown` (file contents) with this itemID.
const itemById = (rundown, itemID) => rundown.templates.find((t) => t.itemID === itemID);

// The value of one data field of an item (f0 by default).
const fieldValue = (item, field = 'f0') => item.DataFields.find((f) => f.field === field).value;

module.exports = { isPlay, itemById, fieldValue };
