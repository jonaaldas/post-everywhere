// Never prints the credential or its verifier. Refuses to overwrite a key file.
import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';

const destination = resolve(process.argv[2] ?? `${homedir()}/.secrets/post-everywhere-agent.env`);
try {
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
  if (!(await lstat(dirname(destination))).isDirectory()) throw new Error('Invalid directory');
  const file = await open(destination, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
  try {
    const key = `pe_agent_${randomBytes(48).toString('base64url')}`;
    const digest = createHash('sha256').update(key).digest('hex');
    await file.writeFile(
      '# Private bot credential. Never commit, print, or send it to chat.\n' +
      `PE_AGENT_API_KEY=${key}\n` +
      '# Set only this verifier in the Vercel production environment.\n' +
      `PE_AGENT_API_KEY_SHA256=${digest}\n` +
      '# Also set PE_AGENT_USER_ID in Vercel to the app users.id for Jonathan.\n'
    );
    await file.sync();
  } finally {
    await file.close();
  }
  console.log(destination);
} catch {
  console.error('Key file was not created. Check the destination directory; existing files are never overwritten.');
  process.exitCode = 1;
}
