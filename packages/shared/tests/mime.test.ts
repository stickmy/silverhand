import { describe, expect, it } from 'vitest';
import {
  ATTACHMENT_MAX_BYTES,
  ATTACHMENT_MEDIA_MAX_BYTES,
  attachmentMediaKind,
  effectiveAttachmentMime,
  isSafeOpenExtension,
  mimeFromFilename,
} from '../src/mime.js';

describe('attachment MIME and media classification', () => {
  it('resolves common audio and video suffixes and permits safe external open', () => {
    for (const [file, mime, kind] of [
      ['voice.mp3', 'audio/mpeg', 'audio'],
      ['note.m4a', 'audio/mp4', 'audio'],
      ['clip.wav', 'audio/wav', 'audio'],
      ['track.ogg', 'audio/ogg', 'audio'],
      ['memo.opus', 'audio/opus', 'audio'],
      ['lossless.flac', 'audio/flac', 'audio'],
      ['sound.aac', 'audio/aac', 'audio'],
      ['voice.weba', 'audio/webm', 'audio'],
      ['demo.mp4', 'video/mp4', 'video'],
      ['demo.m4v', 'video/mp4', 'video'],
      ['screen.mov', 'video/quicktime', 'video'],
      ['capture.webm', 'video/webm', 'video'],
      ['sample.ogv', 'video/ogg', 'video'],
    ] as const) {
      expect(mimeFromFilename(file)).toBe(mime);
      expect(attachmentMediaKind('application/octet-stream', file)).toBe(kind);
      expect(isSafeOpenExtension(file)).toBe(true);
    }
  });

  it('prefers non-generic stored MIME over filename suffix', () => {
    expect(effectiveAttachmentMime('text/plain; charset=utf-8', 'demo.mp4')).toBe('text/plain');
    expect(attachmentMediaKind('text/plain', 'demo.mp4')).toBeNull();
    expect(attachmentMediaKind('video/mp4', 'blob.bin')).toBe('video');
    expect(attachmentMediaKind('audio/mpeg', 'blob.bin')).toBe('audio');
  });

  it('exports coherent attachment size ceilings', () => {
    expect(ATTACHMENT_MAX_BYTES).toBe(10 * 1024 * 1024);
    expect(ATTACHMENT_MEDIA_MAX_BYTES).toBe(100 * 1024 * 1024);
  });
});
