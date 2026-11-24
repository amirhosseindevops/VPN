'use strict';
// Rename the product in one go:  node scripts/rename.js "NewName" "نام فارسی"
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..'), [, , name, fa] = process.argv;
if (!name || !fa) { console.log('usage: node scripts/rename.js "NewName" "نام فارسی"'); process.exit(1); }
const old = require('../src/brand.js'), id = name.toLowerCase().replace(/[^a-z0-9]+/g, '') || 'app';
const brand = { name, nameFa: fa, id, appId: `app.${id}.client`, legacyDirs: [...new Set([...old.legacyDirs, old.id])], legacyNames: [...new Set([...old.legacyNames, old.name])] };
fs.writeFileSync(path.join(root, 'src/brand.js'), `'use strict';\n// Single source of truth for the product name. To rename the app run:  node scripts/rename.js "Name" "نام فارسی"\nmodule.exports = ${JSON.stringify(brand)};\n`);
const pj = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
pj.name = id; pj.description = pj.description.replace(old.name, name); pj.author = name; pj.build.appId = brand.appId; pj.build.productName = name;
fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify(pj, null, 2) + '\n');
const wf = path.join(root, '.github/workflows/build.yml');
if (fs.existsSync(wf)) fs.writeFileSync(wf, fs.readFileSync(wf, 'utf8').split(old.name).join(name));
console.log(`Renamed ${old.name} -> ${name}. Commit, then run the build again. The new installer is named "${name} Setup ....exe".`);
