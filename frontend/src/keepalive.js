// A request sent with keepalive outlives the window that sent it, but browsers refuse one over
// 64 KiB (counted across every such request in flight).
export const fitsKeepalive = body => new Blob([body]).size < 50_000
