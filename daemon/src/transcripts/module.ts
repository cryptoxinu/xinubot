import { XinuError } from '../errors.ts';
import type { DaemonModule } from '../host.ts';
import { registerFacts } from '../policy/index.ts';
import { dataDir } from '../store/datadir.ts';
import { registerFilePreview } from '../tools/files/previews.ts';
import { TRANSCRIPT_TOOL, transcriptLinks, transcriptTool } from '../tools/transcript/transcript.ts';
import { registerLinks } from '../web/address-record.ts';
import { Listener } from './listener.ts';

/** What the frameworks of macOS open. */
const SOUND = [
  ...['.mp3', '.m4a', '.wav', '.aac', '.flac', '.aiff', '.caf', '.amr'],
  ...['.mp4', '.mov', '.m4v'],
];

/** What is said in films, podcasts and recordings, with its times (W37). */
export function transcriptsModule(o: { folder: string }): DaemonModule {
  return {
    name: 'transcripts',
    core: false,
    requires: ['helper', 'toolRegistry'],
    wants: ['fileParts', 'webOpening'],
    wire(h) {
      const listener = new Listener({ helper: () => h.port('helper'), clock: h.clock });
      h.extend('toolRegistry', (r) =>
        r.register(
          transcriptTool({
            web: () => {
              const web = h.optional('webOpening');
              if (web === null) throw new XinuError('unsupported', 'Transcribing a link needs web access.');
              return web;
            },
            files: () => {
              const files = h.optional('fileParts');
              if (files === null)
                throw new XinuError('unsupported', 'Transcribing a file needs file access.');
              return files;
            },
            ...{ listener, folder: dataDir(o.folder).blobs },
          }),
        ),
      );
      registerFacts(TRANSCRIPT_TOOL, 'link', ['address']);
      registerFacts(TRANSCRIPT_TOOL, 'file', []);
      registerLinks(TRANSCRIPT_TOOL, transcriptLinks);
      for (const suffix of SOUND) registerFilePreview(suffix, () => Promise.resolve(null), TRANSCRIPT_TOOL);
    },
  };
}
