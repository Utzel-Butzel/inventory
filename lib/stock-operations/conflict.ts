export function stockGuardFailure(error: unknown) {
  const cause =
    error instanceof Error && error.cause instanceof Error
      ? error.cause
      : error;
  const message = cause instanceof Error ? cause.message : "";
  if (message.includes("LOT_STOCK_CONFLICT"))
    return {
      status: 409 as const,
      code: "LOT_STOCK_CONFLICT",
      message: "Use lot tracking to change stock allocated to a lot.",
    };
  if (message.includes("INSPECTION_HOLD"))
    return {
      status: 409 as const,
      code: "INSPECTION_HOLD",
      message: "This device is on hold until it passes a retest.",
    };
}
