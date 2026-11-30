import { useLayoutEffect, useMemo, useRef } from "react";
import { areSearchParamsEquivalent } from "../utils/searchParams";

export const useRememberSearchParams = (
  searchParams,
  setSearchParams,
  storageKey,
  { previousDefaultCountry } = {},
) => {
  const hasInitialized = useRef(false);
  const restoreAttempts = useRef(0);
  const restoringQuery = useRef(false);
  const normalizedStorageKey = useMemo(
    () => String(storageKey || "").trim(),
    [storageKey],
  );
  const currentQuery = searchParams.toString();

  useLayoutEffect(() => {
    restoringQuery.current = false;
    if (!normalizedStorageKey) return;
    const key = `page-query:${normalizedStorageKey}`;
    let savedQuery = String(sessionStorage.getItem(key) || "").trim();

    if (previousDefaultCountry) {
      const migrationKey = `${key}:country-default-updated`;
      if (!sessionStorage.getItem(migrationKey)) {
        // Older pages saved India even when the user never chose a country.
        const savedParams = new URLSearchParams(savedQuery);
        if (savedParams.get("country") === previousDefaultCountry) {
          savedParams.delete("country");
          savedQuery = savedParams.toString();
          sessionStorage.setItem(key, savedQuery);
        }
        sessionStorage.setItem(migrationKey, "1");
      }
    }

    if (!hasInitialized.current) {
      if (!currentQuery && savedQuery) {
        if (restoreAttempts.current < 5 && !areSearchParamsEquivalent(savedQuery, currentQuery)) {
          restoreAttempts.current += 1;
          restoringQuery.current = true;
          setSearchParams(new URLSearchParams(savedQuery), { replace: true });
          return;
        }
      }

      hasInitialized.current = true;
    }

    if (currentQuery) {
      if (!areSearchParamsEquivalent(savedQuery, currentQuery)) {
        sessionStorage.setItem(key, currentQuery);
      }
    } else {
      sessionStorage.removeItem(key);
    }
  }, [currentQuery, normalizedStorageKey, previousDefaultCountry, setSearchParams]);

  return restoringQuery;
};
