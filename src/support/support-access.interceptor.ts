import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { GqlExecutionContext, type GqlContextType } from '@nestjs/graphql';
import type { Request, Response } from 'express';
import { Observable, tap } from 'rxjs';
import { ALCANCE_DE_SOPORTE_KEY } from '../common/decorators/alcance-de-soporte.decorator';
import type { ContextoGraphql } from '../common/contexto/request-del-contexto';
import {
  SupportReadLogService,
  type CampoGraphql,
} from './application/support-read-log.service';

/**
 * Una fila por request exitoso hecho dentro de una sesión de soporte, por HTTP
 * o por GraphQL. Los que fallan los asienta `GlobalExceptionFilter`, que ya
 * tiene el status traducido (aquí un error de dominio todavía no lo tiene).
 */
@Injectable()
export class SupportAccessInterceptor implements NestInterceptor {
  constructor(
    private readonly lecturas: SupportReadLogService,
    private readonly reflector: Reflector,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType<GqlContextType>() === 'graphql') {
      const gql = GqlExecutionContext.create(context);
      const request = gql.getContext<ContextoGraphql | undefined>()?.req;
      if (!request?.supportSession) return next.handle();
      const campo = gql.getInfo<CampoGraphql | undefined>();
      return next
        .handle()
        .pipe(
          tap((body: unknown) =>
            this.lecturas.registrar(request, 200, body, campo),
          ),
        );
    }
    if (context.getType() !== 'http') return next.handle();
    const request = context.switchToHttp().getRequest<Request>();
    if (!request.supportSession) return next.handle();
    const response = context.switchToHttp().getResponse<Response>();
    const entregaArchivo =
      this.reflector.getAllAndOverride<string | undefined>(
        ALCANCE_DE_SOPORTE_KEY,
        [context.getHandler(), context.getClass()],
      ) === 'files';
    return next
      .handle()
      .pipe(
        tap((body: unknown) =>
          this.lecturas.registrar(
            request,
            response.statusCode,
            body,
            undefined,
            entregaArchivo,
          ),
        ),
      );
  }
}
