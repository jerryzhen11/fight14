// engine/rules.js — 斗十四规则引擎
'use strict';

const { getCardValue, isJoker, isRed, calcRedPoints, getCardRedPoints } = require('./deck');

function canChi(hand, tableCard) {
  if (isJoker(tableCard)) return false;
  const tv = getCardValue(tableCard);
  const need = 14 - tv;
  if (need < 1 || need > 13) return false;
  if (need === tv) return hand.filter(c => !isJoker(c) && getCardValue(c) === tv).length >= 1;
  return hand.some(c => !isJoker(c) && getCardValue(c) === need);
}

function findChiPartner(hand, tableCard) {
  if (!canChi(hand, tableCard)) return null;
  const need = 14 - getCardValue(tableCard);
  return hand.find(c => !isJoker(c) && getCardValue(c) === need) || null;
}

function canPeng(hand, tableCard) {
  const tv = isJoker(tableCard) ? 'J' : getCardValue(tableCard);
  return hand.filter(c => (isJoker(c) ? 'J' : getCardValue(c)) === tv).length >= 2;
}

function findPengCards(hand, tableCard) {
  const tv = isJoker(tableCard) ? 'J' : getCardValue(tableCard);
  return hand.filter(c => (isJoker(c) ? 'J' : getCardValue(c)) === tv).slice(0, 2);
}

function canGang(hand, tableCard) {
  const tv = isJoker(tableCard) ? 'J' : getCardValue(tableCard);
  return hand.filter(c => (isJoker(c) ? 'J' : getCardValue(c)) === tv).length >= 3;
}

function findGangCards(hand, tableCard) {
  const tv = isJoker(tableCard) ? 'J' : getCardValue(tableCard);
  return hand.filter(c => (isJoker(c) ? 'J' : getCardValue(c)) === tv).slice(0, 3);
}

function removeCards(arr, toRemove) {
  const result = [...arr];
  for (const card of toRemove) {
    const idx = result.indexOf(card);
    if (idx !== -1) result.splice(idx, 1);
  }
  return result;
}

function removeCard(hand, card) {
  const idx = hand.indexOf(card);
  if (idx === -1) return null;
  const h = [...hand];
  h.splice(idx, 1);
  return h;
}

function canFormWinningHand(cards) {
  if (cards.length === 0) return true;
  const sorted = [...cards].sort((a, b) => {
    if (isJoker(a) && isJoker(b)) return 0;
    if (isJoker(a)) return 1;
    if (isJoker(b)) return -1;
    return getCardValue(a) - getCardValue(b);
  });
  const first = sorted[0], rest = sorted.slice(1);
  if (!isJoker(first)) {
    const need = 14 - getCardValue(first);
    if (need >= 1 && need <= 13) {
      for (let i = 0; i < rest.length; i++) {
        if (!isJoker(rest[i]) && getCardValue(rest[i]) === need) {
          if (canFormWinningHand([...rest.slice(0, i), ...rest.slice(i + 1)])) return true;
        }
      }
    }
  }
  const fv = isJoker(first) ? 'J' : getCardValue(first);
  const same = rest.filter(c => (isJoker(c) ? 'J' : getCardValue(c)) === fv);
  if (same.length >= 2 && canFormWinningHand(removeCards(rest, same.slice(0, 2)))) return true;
  if (same.length >= 3 && canFormWinningHand(removeCards(rest, same.slice(0, 3)))) return true;
  return false;
}

function calcTotalRedPoints(hand, exposedSets, newCard) {
  let total = calcRedPoints(hand);
  if (newCard) total += getCardRedPoints(newCard);
  for (const set of (exposedSets || [])) total += calcRedPoints(set.cards || []);
  return total;
}

function canHu(hand, tableCard, exposedSets = []) {
  const all = tableCard ? [...hand, tableCard] : [...hand];
  if (!canFormWinningHand(all)) return false;
  const allCards = [...all, ...(exposedSets).flatMap(s => s.cards || [])];
  if (allCards.every(c => isRed(c) || isJoker(c))) return true;
  if (allCards.every(c => !isRed(c))) return true;
  return calcTotalRedPoints(hand, exposedSets, tableCard) >= 20;
}

function detectSpecialWin(hand, exposedSets, tableCard, isDealer, isFirstDiscard, discardedBy) {
  const allCards = [...hand, ...(tableCard ? [tableCard] : []), ...exposedSets.flatMap(s => s.cards)];
  return {
    tianzou: isDealer && !tableCard && hand.length === 8,
    jiedi: isFirstDiscard && discardedBy !== null,
    quanhong: allCards.every(c => isRed(c) || isJoker(c)),
    quanhei: allCards.every(c => !isRed(c)),
  };
}

function isPeng(cards) {
  if (cards.length !== 3) return false;
  const v0 = isJoker(cards[0]) ? 'J' : getCardValue(cards[0]);
  return cards.every(c => (isJoker(c) ? 'J' : getCardValue(c)) === v0);
}

function isGang(cards) {
  if (cards.length !== 4) return false;
  const v0 = isJoker(cards[0]) ? 'J' : getCardValue(cards[0]);
  return cards.every(c => (isJoker(c) ? 'J' : getCardValue(c)) === v0);
}

function validateInvest(hand, sets) {
  if (!sets || sets.length === 0) return { valid: true, drawCount: 0, remaining: [...hand] };
  let drawCount = 0;
  let remaining = [...hand];
  for (const { type, cards } of sets) {
    for (const card of cards) {
      const idx = remaining.indexOf(card);
      if (idx === -1) return { valid: false, error: `手牌中没有 ${card}` };
      remaining.splice(idx, 1);
    }
    if (type === 'joker') {
      if (cards.length !== 1 || !isJoker(cards[0])) return { valid: false, error: '鬼牌投牌格式错误' };
      drawCount += 1;
    } else if (type === 'peng') {
      if (!isPeng(cards)) return { valid: false, error: '碰牌不合法' };
      drawCount += 1;
    } else if (type === 'gang') {
      if (!isGang(cards)) return { valid: false, error: '杠牌不合法' };
      drawCount += 2;
    } else {
      return { valid: false, error: `未知投牌类型: ${type}` };
    }
  }
  return { valid: true, drawCount, remaining };
}

module.exports = {
  canChi, findChiPartner, canPeng, findPengCards, canGang, findGangCards,
  canHu, detectSpecialWin, validateInvest, removeCards, removeCard,
  canFormWinningHand, calcTotalRedPoints,
};
