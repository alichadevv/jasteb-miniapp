// Penyimpanan sederhana berbasis file JSON (cukup untuk skala kecil-menengah)
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'data.json');

const defaults = { users: {}, products: {}, groups: {}, campaigns: {}, orders: {}, nextId: 1 };

function load() {
  try {
    return { ...defaults, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
  } catch {
    return { ...defaults };
  }
}

let state = load();

function save() {
  fs.writeFileSync(FILE, JSON.stringify(state, null, 2));
}

function id() {
  return String(state.nextId++);
}

module.exports = { state: () => state, save, id };
