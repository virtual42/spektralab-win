import cli from '@tauri-apps/cli';

process.env.SPEKTRALAB_MOCK_HOST = '1';
try {
  await cli.run(['dev', ...process.argv.slice(2)], 'tauri');
} catch (error) {
  cli.logError(error.message);
  process.exitCode = 1;
}
