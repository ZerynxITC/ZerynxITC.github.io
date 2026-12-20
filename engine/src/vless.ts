// Stable module surface for the core Worker. The tunnel implementation is
// kept in its own module so it can be tested and loaded independently.
export { handleVlessWebSocket, handleTrojanWebSocket } from "./vless-handler";
