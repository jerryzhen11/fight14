// engine/deck.js — 牌堆管理
'use strict';

const SUITS = ['H', 'D', 'C', 'S'];
const VALUES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];

function createDeck() {
  const cards = [];
  for (const suit of SUITS) {
    for (const val of VALUES) cards.push(`${suit}${val}`);
  }
  cards.push('J0', 'J1', 'J2', 'J3');
  return cards; // 56张
}

function shuffle(deck) {
  const d = [...deck];
  for (let i = d.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

function deal(deck) {
  let idx = 0;
  const hands = [];
  for (let i = 0; i < 4; i++) {
    const count = i === 0 ? 8 : 7;
    hands.push(deck.slice(idx, idx + count));
    idx += count;
  }
  return { hands, drawPile: deck.slice(idx) };
}

function getCardValue(card) {
  if (isJoker(card)) return 0;
  return parseInt(card.slice(1), 10);
}

function isJoker(card) { return card[0] === 'J'; }
function isRed(card)   { return card[0] === 'H' || card[0] === 'D'; }

function getCardRedPoints(card) {
  if (isJoker(card) || !isRed(card)) return 0;
  const val = getCardValue(card);
  return val >= 11 ? 1 : val;
}

function calcRedPoints(cards) {
  return cards.reduce((s, c) => s + getCardRedPoints(c), 0);
}

module.exports = { createDeck, shuffle, deal, getCardValue, isJoker, isRed, getCardRedPoints, calcRedPoints };
