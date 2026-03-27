// server/db.js — MongoDB 连接单例
'use strict';

const { MongoClient } = require('mongodb');

const URI = process.env.MONGODB_URI;
if (!URI) throw new Error('缺少环境变量 MONGODB_URI');

let client;
let db;

async function getDb() {
  if (db) return db;
  client = new MongoClient(URI);
  await client.connect();
  db = client.db('fight14');
  console.log('MongoDB connected');
  return db;
}

module.exports = { getDb };
