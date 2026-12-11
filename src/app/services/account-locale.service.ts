import { isPlatformBrowser } from "@angular/common";
import { DestroyRef, Injectable, LOCALE_ID, PLATFORM_ID, inject } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { catchError, distinctUntilChanged, EMPTY, map, switchMap, take } from "rxjs";
import { normalizeUiLocale } from "../config/ui-locales";
import { AuthenticationService } from "./firebase/authentication.service";
import { UsersService } from "./firebase/firestore/users.service";

/**
 * Keeps the app language on the signed-in account (`private_data/main`
 * `ui_locale`), so account emails, such as age notices, and other server
 * messages use it. Written only when it changed. Suspended accounts may still
 * write it (Firestore rules allow this one field), so a suspension notice
 * reaches them in their language.
 */
@Injectable({ providedIn: "root" })
export class AccountLocaleService {
  private readonly auth = inject(AuthenticationService);
  private readonly users = inject(UsersService);
  private readonly locale = normalizeUiLocale(inject(LOCALE_ID));

  constructor() {
    if (!isPlatformBrowser(inject(PLATFORM_ID))) return;
    this.auth.authState$
      .pipe(
        map((user) => user?.uid ?? null),
        distinctUntilChanged(),
        switchMap((uid) =>
          uid
            ? this.users.getPrivateData(uid).pipe(
                take(1),
                map((data) => ({ uid, stored: data?.ui_locale })),
                catchError(() => EMPTY),
              )
            : EMPTY,
        ),
        takeUntilDestroyed(inject(DestroyRef)),
      )
      .subscribe(({ uid, stored }) => {
        if (stored === this.locale) return;
        this.users.updatePrivateData(uid, { ui_locale: this.locale }).catch((error: unknown) => {
          console.warn("Could not save the app language", error);
        });
      });
  }
}
