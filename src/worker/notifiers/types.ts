export interface AlertMessagePayload {
  title: string;
  body: string;
  bankName: string;
  currency: string;
  currencyName: string;
  rateFieldLabel: string;
  actualValue: number;
  thresholdText: string;
  publishedAt: string;
  dashboardUrl?: string;
}
