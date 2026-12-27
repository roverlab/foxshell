/** Direction of a transfer between the local pane (left) and the remote pane (right). */
export type TransferDirection = "upload" | "download";

/**
 * Formats a transfer's endpoints in data-flow order. An upload reads from the
 * local pane and writes to the remote one, so the arrow points local → remote;
 * a download reads from the remote pane and writes to the local one, so its
 * arrow points remote → local.
 */
export function transferRoute(direction: TransferDirection, localPath: string, remotePath: string): string {
  return direction === "upload" ? `${localPath} → ${remotePath}` : `${remotePath} → ${localPath}`;
}
