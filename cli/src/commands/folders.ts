import type { JsonObject } from '@xinu/proto';
import type { Client } from '../client.ts';
import type { Output } from '../io.ts';

interface Folder extends JsonObject {
  folderId: string;
  space: string;
  path: string;
  access: 'read' | 'write';
}

export async function folders(client: Client, out: Output): Promise<void> {
  const { folders: all } = await client.get<{ folders: Folder[] }>('/policy');
  for (const f of all)
    out.put(
      f,
      [f.folderId, f.space, f.access === 'read' ? 'only read' : 'read and change', f.path].join('  '),
    );
}

export async function closeFolder(client: Client, out: Output, id: string, op?: string): Promise<void> {
  const done = await client.change<JsonObject>(`/folders/${encodeURIComponent(id)}/close`, {}, op);
  out.put(done, `closed ${id}. To open it again, sign it in the app.`);
}
