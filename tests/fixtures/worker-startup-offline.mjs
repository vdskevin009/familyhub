// Used only in the isolated worker process. Startup integrations have no
// external source, credentials or notification recipients in this fixture.
globalThis.fetch = async () => { throw new Error('External source unavailable in the synthetic startup fixture.'); };

// The real Windows supervisor starts Node without an IPC channel. The test can
// stop only its own synthetic child, without looking up or killing a system PID.
if (process.env.FAMILYHUB_TEST_CONTROL_DIR) {
  const { writeFile, access } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const directory = process.env.FAMILYHUB_TEST_CONTROL_DIR;
  await writeFile(join(directory,'started-'+process.pid), '');
  setInterval(async () => {
    try { await access(join(directory,'stop-'+process.pid)); }
    catch { return; }
    process.exit(0);
  }, 150).unref();
}
