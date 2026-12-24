import { sh } from './sys.ts';

export interface SocketLine {
  pid: number;
  proto: 'TCP' | 'UDP' | 'unix';
  name: string;
  state: string;
}
export async function socketsOf(pids: number[]): Promise<SocketLine[]> {
  if (pids.length === 0) return [];
  const list = ['-nP', '-a', '-p', pids.join(',')];
  const [inet, unix] = await Promise.all([
    sh('/usr/sbin/lsof', [...list, '-i', '-F', 'pPnT']),
    sh('/usr/sbin/lsof', [...list, '-U', '-F', 'pPn']),
  ]);
  return [...parse(inet, false), ...parse(unix, true)];
}
function parse(out: string, unix: boolean): SocketLine[] {
  const lines: SocketLine[] = [];
  let pid = 0;
  let cur: SocketLine | undefined;
  for (const l of out.split('\n')) {
    const v = l.slice(1);
    if (l[0] === 'p') pid = +v;
    else if (l[0] === 'f') lines.push((cur = { pid, proto: unix ? 'unix' : 'TCP', name: '', state: '' }));
    else if (cur && l[0] === 'P' && !unix) cur.proto = v as 'TCP' | 'UDP';
    else if (cur && l[0] === 'n') cur.name = v;
    else if (cur && l.startsWith('TST=')) cur.state = l.slice(4);
  }
  return lines;
}

/** What rule 4 of L17 stops Chrome for: a listening TCP port, a UDP port open to others, or a debugging socket. */
export function faults(lines: SocketLine[], proxyPort: number): string[] {
  const bad: string[] = [];
  for (const s of lines) {
    if (s.proto === 'TCP' && s.state === 'LISTEN') bad.push(`listens on ${s.name}`);
    if (s.proto === 'TCP' && s.state !== 'LISTEN' && s.name.includes('->') && !s.name.endsWith(`->127.0.0.1:${proxyPort}`)) bad.push(`connection ${s.name}`);
    // A page that makes a peer connection has Chrome open UDP ports; `egress` shows that nothing leaves by them.
    if (s.proto === 'UDP' && (s.name.includes('->') || s.name.endsWith(':5353'))) bad.push(`udp ${s.name}`);
    if (s.proto === 'unix' && /devtools|debug/i.test(s.name)) bad.push(`debugging socket ${s.name}`);
  }
  return bad;
}
