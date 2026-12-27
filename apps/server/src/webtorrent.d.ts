declare module 'webtorrent' {
  import type { Readable } from 'node:stream';

  export interface TorrentFile {
    name: string;
    path: string;
    length: number;
    offset?: number;
    downloaded: number;
    progress: number;
    select(priority?: number): void;
    deselect(): void;
    createReadStream(opts?: { start?: number; end?: number }): Readable;
  }

  export interface Torrent {
    infoHash: string;
    name: string;
    magnetURI: string;
    progress: number;
    downloadSpeed: number;
    uploadSpeed: number;
    numPeers: number;
    downloaded: number;
    length: number;
    pieceLength?: number;
    timeRemaining: number;
    ready: boolean;
    paused: boolean;
    files: TorrentFile[];
    critical?(start: number, end: number): void;
    select?(start: number, end: number, priority?: number): void;
    once(event: 'metadata', listener: () => void): this;
    once(event: 'error', listener: (err: string | Error) => void): this;
    destroy(opts?: { destroyStore?: boolean }, cb?: () => void): void;
  }

  export interface Instance {
    torrents: Torrent[];
    add(torrentId: string | Buffer, opts?: { path?: string }): Torrent;
    get(torrentId: string): Promise<Torrent | null> | Torrent | null;
    on(event: 'error', listener: (err: string | Error) => void): this;
    destroy(cb?: () => void): void;
  }

  const WebTorrent: new (opts?: Record<string, unknown>) => Instance;
  export default WebTorrent;
}
