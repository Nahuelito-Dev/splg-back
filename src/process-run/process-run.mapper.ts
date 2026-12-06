import { CATALOGO } from './domain/process-catalog';
import { AdminNotification } from '../admin-notifications/entities/admin-notification.entity';
import {
  ProcessRunDetailResponseDto,
  ProcessRunDetailV2ResponseDto,
  ProcessRunRequesterDto,
  ProcessRunResponseDto,
} from './dto/process-run-response.dto';
import { ProcessRun } from './entities/process-run.entity';
import { sanitizarError } from './domain/sanitizar-error';
import { User } from '../users/entities/user.entity';

export class ProcessRunMapper {
  /**
   * Una corrida global (`distributorId` nulo) recorre a todas las distribuidoras:
   * sus contadores y su error cuentan lo que pasó en toda la plataforma, así que
   * sólo los ve el administrador general. Al admin de una empresa le queda la
   * salud (estado, horas, duración).
   */
  static toDto(run: ProcessRun, verDetalle: boolean): ProcessRunResponseDto {
    const oculto = run.distributorId === null && !verDetalle;
    const dto = new ProcessRunResponseDto();
    dto.id = run.runId;
    dto.process = run.process;
    dto.title = CATALOGO[run.process].title;
    dto.distributorId = run.distributorId;
    dto.startedAt = run.startedAt;
    dto.finishedAt = run.finishedAt;
    dto.durationMs = run.finishedAt
      ? run.finishedAt.getTime() - run.startedAt.getTime()
      : null;
    dto.status = run.status;
    dto.counters = oculto ? {} : run.counters;
    dto.error = oculto || !run.error ? null : sanitizarError(run.error);
    dto.trigger = run.trigger;
    return dto;
  }

  /** El detalle completo: sólo lo ve el administrador general. */
  static toDetailV2Dto(
    run: ProcessRun,
    avisos: AdminNotification[],
  ): ProcessRunDetailV2ResponseDto {
    const dto = Object.assign(
      new ProcessRunDetailV2ResponseDto(),
      ProcessRunMapper.toDto(run, true),
    );
    dto.durationMs = run.durationMs ?? dto.durationMs;
    dto.module = CATALOGO[run.process].module;
    dto.requestedBy = run.requestedBy;
    dto.instance = run.instance;
    dto.companies = run.companies;
    dto.errorFingerprint = run.errorFingerprint;
    dto.traceId = run.traceId;
    dto.notifications = avisos.map((a) => ({
      id: a.notificationId,
      kind: a.kind,
      distributorId: a.distributorId,
      createdAt: a.createdAt,
    }));
    return dto;
  }

  static toDetailDto(
    run: ProcessRun,
    avisos: AdminNotification[],
    solicitante: User | null,
  ): ProcessRunDetailResponseDto {
    return Object.assign(
      new ProcessRunDetailResponseDto(),
      ProcessRunMapper.toDetailV2Dto(run, avisos),
      {
        requestedByUser: solicitante
          ? ProcessRunMapper.toRequesterDto(solicitante)
          : null,
      },
    );
  }

  private static toRequesterDto(user: User): ProcessRunRequesterDto {
    const dto = new ProcessRunRequesterDto();
    dto.userId = user.userId;
    dto.fullName = user.fullName ?? null;
    dto.email = user.email ?? null;
    return dto;
  }
}
