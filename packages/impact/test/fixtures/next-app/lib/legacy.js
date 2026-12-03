const { taxRate } = require('./tax');

function cartTotal(prices) {
  return prices.reduce((sum, p) => sum + p, 0) * (1 + taxRate);
}

module.exports = { cartTotal };
