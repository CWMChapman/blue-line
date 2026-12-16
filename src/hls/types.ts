export interface ByteRange {
  offset: number;
  length: number;
}

export interface Variant {
  uri: string;
  bandwidth: number;
  averageBandwidth?: number;
  codecs: string[];
  resolution?: { width: number; height: number };
  frameRate?: number;
  /** GROUP-ID of the audio renditions that go with this variant. */
  audioGroup?: string;
}

export interface AudioRendition {
  groupId: string;
  name: string;
  language?: string;
  default: boolean;
  autoselect: boolean;
  channels?: string;
  /** Absent when the audio is muxed into the variant's own segments. */
  uri?: string;
}

export interface MasterPlaylist {
  type: 'master';
  variants: Variant[];
  audio: AudioRendition[];
}

export interface InitSegment {
  uri: string;
  byteRange?: ByteRange;
}

export interface Segment {
  uri: string;
  duration: number;
  /** Start time on the playlist timeline (sum of the previous durations). */
  start: number;
  sequence: number;
  byteRange?: ByteRange;
  init?: InitSegment;
  discontinuity: boolean;
}

export interface MediaPlaylist {
  type: 'media';
  targetDuration: number;
  mediaSequence: number;
  playlistType?: 'VOD' | 'EVENT';
  endList: boolean;
  totalDuration: number;
  segments: Segment[];
}

export type Playlist = MasterPlaylist | MediaPlaylist;

export class PlaylistError extends Error {
  override name = 'PlaylistError';
}
