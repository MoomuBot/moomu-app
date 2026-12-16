/** English defaults. Override per instance with `labels`, or app-wide with `LocaleProvider`. */
export const priceTargetFanMessages = {
  label: "Growth at the current pace",
  chart: "{label}, projected total {mean}, current total {current}",
  target: "{key}",
  targetButton: "{key}, projected total {price}, {rate} per day",
  history: "Running total by day",
  price: "Total",
  pace: "Per day",
  vsNow: "Added",
  now: "Yesterday",
  horizon: "Projection",
};

export type PriceTargetFanMessages = typeof priceTargetFanMessages;
