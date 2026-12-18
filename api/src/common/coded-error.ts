import { HttpException } from '@nestjs/common';
import { withApiErrorCode, type ApiErrorCode } from '../shared';

/**
 * Dokłada do wyjątku stabilny `code` (i `params`) — ciało odpowiedzi poza tym BEZ zmian
 * (`statusCode`, `message` po polsku, `error`). Front tłumaczy kod na język gościa (`apierr.<KOD>`).
 * Użycie: `throw coded(new ForbiddenException('Zapisy… zamknięte.'), 'REGISTRATION_CLOSED')`.
 */
export function coded<E extends HttpException>(exc: E, code: ApiErrorCode, params?: Record<string, string | number>): HttpException {
  const status = exc.getStatus();
  return new HttpException(withApiErrorCode(exc.getResponse(), status, code, params), status);
}
