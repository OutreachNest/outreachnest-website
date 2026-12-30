// posts-data.json is the source of truth for articles. Run `node tests_price_ext/build_posts_js.js`
// after editing it, so the browser copy (posts.js) shows the same text the server sends.
// posts.js is browser-cached for 24 h, so every page that loads it carries a hash of its content:
// a changed article list means a new URL.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const root = process.argv[2] || path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const posts = JSON.parse(read('posts-data.json'));
const js = '// Generated from posts-data.json by tests_price_ext/build_posts_js.js\nwindow.POSTS = ' + JSON.stringify(posts, null, 1) + ';\n';
fs.writeFileSync(path.join(root, 'posts.js'), js);
const version = crypto.createHash('sha256').update(js).digest('hex').slice(0, 10);
for (const page of ['blog.html', 'post.html', 'index.html']) {
  fs.writeFileSync(path.join(root, page), read(page).replace(/(["'])posts\.js(\?v=[^"']*)?\1/g, `$1posts.js?v=${version}$1`));
}
