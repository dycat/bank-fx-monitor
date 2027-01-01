import type { FxRateQuote } from "../../shared/types";
import { round4 } from "./validation";

/**
 * Derives 兴业寰宇人生借记卡 (CIB Global Life Debit Card) FX rates from CIB retail FX quotes.
 *
 * Per CIB's official Global Life Debit Card terms:
 * "购汇结汇交易费率享5折优惠" where "交易费率指购汇/结汇价格与中间价格的差值".
 * - Discounted Buy  = middle - (1 - discount) * (middle - buy)  = (middle + buy) / 2   (at 50% off)
 * - Discounted Sell = middle + (1 - discount) * (sell - middle) = (middle + sell) / 2  (at 50% off)
 */
export function deriveCibGlobalLifeRates(
  cibQuotes: FxRateQuote[],
  spreadDiscount = 0.5,
): FxRateQuote[] {
  const keepRatio = 1 - spreadDiscount;

  return cibQuotes.map((quote) => {
    const middle =
      quote.middleRate ??
      (quote.spotBuy !== null && quote.spotSell !== null
        ? round4((quote.spotBuy + quote.spotSell) / 2)
        : quote.cashBuy !== null && quote.cashSell !== null
          ? round4((quote.cashBuy + quote.cashSell) / 2)
          : null);

    if (middle === null) {
      return {
        ...quote,
        bank: "cib_global",
      };
    }

    const discountBuy = (buy: number | null): number | null => {
      if (buy === null) return null;
      if (buy >= middle) return round4(buy);
      return round4(middle - keepRatio * (middle - buy));
    };

    const discountSell = (sell: number | null): number | null => {
      if (sell === null) return null;
      if (sell <= middle) return round4(sell);
      return round4(middle + keepRatio * (sell - middle));
    };

    return {
      ...quote,
      bank: "cib_global",
      spotBuy: discountBuy(quote.spotBuy),
      cashBuy: discountBuy(quote.cashBuy),
      spotSell: discountSell(quote.spotSell),
      cashSell: discountSell(quote.cashSell),
      middleRate: round4(middle),
    };
  });
}
