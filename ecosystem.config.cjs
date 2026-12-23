const path = require('path');
const os = require('os');

const root = process.env.ZYLOS_DIR || path.join(os.homedir(), 'zylos');

module.exports = {
  apps: [{
    name: 'zylos-volcengine-speech',
    script: 'src/index.js',
    cwd: path.join(root, '.claude/skills/volcengine-speech'),
    env: {
      NODE_ENV: 'production'
    },
    // Restart on failure
    autorestart: true,
    max_restarts: 10,
    restart_delay: 5000,
    // Logs managed by PM2
    error_file: path.join(root, 'components/volcengine-speech/logs/error.log'),
    out_file: path.join(root, 'components/volcengine-speech/logs/out.log'),
    log_date_format: 'YYYY-MM-DD HH:mm:ss'
  }]
};
