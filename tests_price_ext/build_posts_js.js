// posts-data.json is the source of truth for articles. Run `node tests_price_ext/build_posts_js.js`
// after editing it, so the browser copy (posts.js) shows the same text the server sends.
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const posts = JSON.parse(fs.readFileSync(path.join(root, 'posts-data.json'), 'utf8'));
fs.writeFileSync(path.join(root, 'posts.js'),
  '// Generated from posts-data.json by tests_price_ext/build_posts_js.js\nwindow.POSTS = ' + JSON.stringify(posts, null, 1) + ';\n');
