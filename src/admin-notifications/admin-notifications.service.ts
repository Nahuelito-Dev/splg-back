import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  EntityManager,
  In,
  IsNull,
  Repository,
  SelectQueryBuilder,
} from 'typeorm';
import { AdminService } from '../admin/admin.service';
import { codigoSqlDelError } from '../common/errors/db-exceptions';
import { NotificarAdminEvent } from '../common/events/notificar-admin.event';
import { AdminNotificationMapper } from './admin-notifications.mapper';
import {
  CATEGORIA_POR_OMISION,
  categoriaDelAviso,
  contadoresVacios,
  tiposDeLaCategoria,
  tiposFueraDeLaOmision,
  type CategoriaDeAviso,
} from './categorias-de-avisos';
import {
  AdminNotificationListResponseDto,
  AdminNotificationListV3ResponseDto,
  AdminNotificationResponseDto,
  AdminNotificationV3ResponseDto,
  ReadAllResponseDto,
  UnreadCountResponseDto,
  UnreadCountV3ResponseDto,
} from './dto/admin-notification-response.dto';
import { QueryAdminNotificationsDto } from './dto/query-admin-notifications.dto';
import { QueryAdminNotificationsV3Dto } from './dto/query-admin-notifications-v3.dto';
import { AdminNotification } from './entities/admin-notification.entity';
import { AdminNotificationRead } from './entities/admin-notification-read.entity';
import { EmailSenderPort } from '../email/ports/email-sender.port';
import { EnlacesDeLaApp } from '../email/enlaces-de-la-app';
import { MarcasDeCorreo } from '../email/marcas-de-correo.service';
import { correoDelAviso, rutaDelPanelDelAviso } from './aviso-por-correo';

const UNICO_VIOLADO = '23505';

interface DatosDelCorreo {
  destinatarios: string[];
  marca: Awaited<ReturnType<MarcasDeCorreo['deDistribuidora']>>;
}
const TITULO_MAX = 160;

/**
 * La bandeja de avisos de los administradores. Los avisos son de la
 * distribuidora; la lectura es de cada admin. `distributorId` `null` es el
 * super admin fuera del modo soporte: la bandeja de plataforma (avisos sin
 * distribuidora), nunca las de las empresas.
 */
@Injectable()
export class AdminNotificationsService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(AdminNotification)
    private readonly avisos: Repository<AdminNotification>,
    @InjectRepository(AdminNotificationRead)
    private readonly lecturas: Repository<AdminNotificationRead>,
    private readonly admins: AdminService,
    private readonly emailSender: EmailSenderPort,
    private readonly enlaces: EnlacesDeLaApp,
    private readonly marcas: MarcasDeCorreo,
  ) {}

  private readonly logger = new Logger(AdminNotificationsService.name);

  /**
   * Guarda el aviso y, si lleva correo, lo encola para los admins activos de la
   * distribuidora. Devuelve `null` si esa distribuidora (o la plataforma, con
   * `distributorId` nulo) ya tiene uno con la misma `dedupeKey` (no se repite ni
   * se vuelve a avisar). La consulta previa es el camino normal; el único
   * `(distributor_id, dedupe_key)` de la base (y el parcial de la plataforma)
   * cubre a dos emisores simultáneos: el segundo `save` falla con 23505 y se
   * toma como repetido. Se usa `save` para que la auditoría de datos lo registre.
   *
   * El aviso y sus correos se guardan en una misma transacción (la de quien
   * llama si pasa `manager`, en un savepoint). Los destinatarios y la marca se
   * leen antes de abrirla: dentro, una lectura con otra conexión del pool
   * podría esperar a una conexión que nunca se libera si llegan muchos avisos
   * juntos. Si el encolado falla, el aviso queda igual en la bandeja (sin
   * correo): un aviso nunca se pierde por su correo. `emailed_at` lo marca la
   * cola al enviarlo.
   */
  async registrar(
    evento: NotificarAdminEvent,
    manager?: EntityManager,
  ): Promise<AdminNotification | null> {
    const avisos = manager
      ? manager.getRepository(AdminNotification)
      : this.avisos;
    const existente = await avisos.findOne({
      where: {
        // Con `null` TypeORM no filtra la columna: hay que pedir `IS NULL` explícito.
        distributorId: evento.distributorId ?? IsNull(),
        dedupeKey: evento.dedupeKey,
      },
      select: { notificationId: true },
    });
    if (existente) return null;

    // Si no se pueden leer los destinatarios, el aviso se guarda igual, sin correo.
    const correo = await this.datosDelCorreo(evento).catch((error: unknown) => {
      this.logger.warn(
        `No se pudieron leer los destinatarios del aviso ${evento.dedupeKey}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    });
    const guardar = (tx: EntityManager) => this.guardar(tx, evento, correo);
    try {
      // Con la transacción de quien llama, en un savepoint: un 23505 deshace
      // sólo el aviso y no aborta la transacción del llamador.
      return await (manager
        ? manager.transaction(guardar)
        : this.dataSource.transaction(guardar));
    } catch (error) {
      if (codigoSqlDelError(error) === UNICO_VIOLADO) return null;
      throw error;
    }
  }

  /** Destinatarios y marca del correo del aviso, o `null` si no lleva correo. */
  private async datosDelCorreo(
    evento: NotificarAdminEvent,
  ): Promise<DatosDelCorreo | null> {
    if (!evento.email || !evento.distributorId || evento.recipientUserId) {
      return null;
    }
    const destinatarios = await this.admins.emailsDeAdminsActivos(
      evento.distributorId,
    );
    if (destinatarios.length === 0) return null;
    return {
      destinatarios,
      marca: await this.marcas.deDistribuidora(evento.distributorId),
    };
  }

  private async guardar(
    tx: EntityManager,
    evento: NotificarAdminEvent,
    correo: DatosDelCorreo | null,
  ): Promise<AdminNotification> {
    const avisos = tx.getRepository(AdminNotification);
    const aviso = await avisos.save(
      avisos.create({
        distributorId: evento.distributorId,
        kind: evento.kind,
        title: evento.title.slice(0, TITULO_MAX),
        body: evento.body,
        linkEntity: evento.link?.entity ?? null,
        linkId: evento.link?.id ?? null,
        dedupeKey: evento.dedupeKey,
        email: evento.email,
        emailedAt: null,
        traceId: evento.traceId,
        recipientUserId: evento.recipientUserId,
      }),
    );
    if (correo) {
      try {
        await tx.transaction((sp) => this.encolarCorreos(sp, aviso, correo));
      } catch (error) {
        this.logger.warn(
          `No se pudo encolar el correo del aviso ${aviso.notificationId}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    return aviso;
  }

  /** Encola un correo por admin, con la transacción del aviso. */
  private async encolarCorreos(
    manager: EntityManager,
    aviso: AdminNotification,
    { destinatarios, marca }: DatosDelCorreo,
  ): Promise<void> {
    const distributorId = aviso.distributorId as string;
    const ruta = rutaDelPanelDelAviso(aviso);
    const correo = correoDelAviso(
      aviso,
      ruta === null ? null : this.enlaces.panel(ruta),
      marca,
    );
    for (const to of destinatarios) {
      await this.emailSender.send({
        to,
        subject: correo.asunto,
        html: correo.html,
        text: correo.text,
        registro: { type: 'ADMIN_NOTIFICATION', distributorId },
        dedupeKey: `admin-notification:${aviso.notificationId}:${to.toLowerCase()}`,
        adminNotificationId: aviso.notificationId,
        manager,
      });
    }
  }

  async listar(
    userId: string,
    distributorId: string | null,
    query: QueryAdminNotificationsDto,
  ): Promise<AdminNotificationListResponseDto> {
    const { avisos, total, leidoEn } = await this.consultar(
      userId,
      distributorId,
      query,
    );
    return {
      items: avisos.map((a) =>
        AdminNotificationMapper.toDto(a, leidoEn.get(a.notificationId) ?? null),
      ),
      total,
    };
  }

  /** La bandeja de la v3: cada aviso con su tema y, si se pide, sólo los de un tema. */
  async listarV3(
    userId: string,
    distributorId: string | null,
    query: QueryAdminNotificationsV3Dto,
  ): Promise<AdminNotificationListV3ResponseDto> {
    const { avisos, total, leidoEn } = await this.consultar(
      userId,
      distributorId,
      query,
      query.category,
    );
    return {
      items: avisos.map((a) =>
        AdminNotificationMapper.toV3Dto(
          a,
          leidoEn.get(a.notificationId) ?? null,
        ),
      ),
      total,
    };
  }

  private async consultar(
    userId: string,
    distributorId: string | null,
    query: QueryAdminNotificationsDto,
    categoria?: CategoriaDeAviso,
  ): Promise<{
    avisos: AdminNotification[];
    total: number;
    leidoEn: Map<string, Date>;
  }> {
    const qb = this.delAlcance(distributorId, userId);
    if (query.unread !== undefined) {
      this.filtrarLeidos(qb, userId, query.unread ? 'sin_leer' : 'leidos');
    }
    if (categoria) this.filtrarCategoria(qb, categoria);
    const [avisos, total] = await qb
      .orderBy('n.createdAt', 'DESC')
      .addOrderBy('n.notificationId', 'DESC')
      .take(query.limit)
      .skip(query.offset)
      .getManyAndCount();

    const lecturas = avisos.length
      ? await this.lecturas.find({
          where: {
            userId,
            notificationId: In(avisos.map((a) => a.notificationId)),
          },
        })
      : [];
    return {
      avisos,
      total,
      leidoEn: new Map(lecturas.map((l) => [l.notificationId, l.readAt])),
    };
  }

  async contarSinLeer(
    userId: string,
    distributorId: string | null,
  ): Promise<UnreadCountResponseDto> {
    const qb = this.delAlcance(distributorId, userId);
    this.filtrarLeidos(qb, userId, 'sin_leer');
    return { count: await qb.getCount() };
  }

  /** Los sin leer en total y por tema (las seis claves, en 0 si no hay). */
  async contarSinLeerV3(
    userId: string,
    distributorId: string | null,
  ): Promise<UnreadCountV3ResponseDto> {
    const qb = this.delAlcance(distributorId, userId)
      .select('n.kind', 'kind')
      .addSelect('COUNT(*)', 'cantidad')
      .groupBy('n.kind');
    this.filtrarLeidos(qb, userId, 'sin_leer');
    const filas = await qb.getRawMany<{ kind: string; cantidad: string }>();
    const byCategory = contadoresVacios();
    for (const f of filas) {
      byCategory[categoriaDelAviso(f.kind)] += Number(f.cantidad);
    }
    const count = Object.values(byCategory).reduce((a, b) => a + b, 0);
    return { count, byCategory };
  }

  /** Idempotente: marcar dos veces deja la primera fecha. Un aviso de otra empresa es 404. */
  async marcarLeido(
    userId: string,
    distributorId: string | null,
    notificationId: string,
  ): Promise<AdminNotificationResponseDto> {
    const { aviso, readAt } = await this.leerAviso(
      userId,
      distributorId,
      notificationId,
    );
    return AdminNotificationMapper.toDto(aviso, readAt);
  }

  /** Lo mismo que `marcarLeido`, con la forma de la v3. */
  async marcarLeidoV3(
    userId: string,
    distributorId: string | null,
    notificationId: string,
  ): Promise<AdminNotificationV3ResponseDto> {
    const { aviso, readAt } = await this.leerAviso(
      userId,
      distributorId,
      notificationId,
    );
    return AdminNotificationMapper.toV3Dto(aviso, readAt);
  }

  private async leerAviso(
    userId: string,
    distributorId: string | null,
    notificationId: string,
  ): Promise<{ aviso: AdminNotification; readAt: Date }> {
    const aviso = await this.delAlcance(distributorId, userId)
      .andWhere('n.notificationId = :notificationId', { notificationId })
      .getOne();
    if (!aviso) throw new NotFoundException('No existe ese aviso');

    let lectura = await this.lecturas.findOneBy({ notificationId, userId });
    if (!lectura) {
      try {
        lectura = await this.lecturas.save(
          this.lecturas.create({ notificationId, userId, readAt: new Date() }),
        );
      } catch (error) {
        // Otra solicitud lo marcó en el mismo instante: ya está leído.
        if (codigoSqlDelError(error) !== UNICO_VIOLADO) throw error;
        lectura = await this.lecturas.findOneByOrFail({
          notificationId,
          userId,
        });
      }
    }
    return { aviso, readAt: lectura.readAt };
  }

  /**
   * Marca como leídos los avisos sin leer del alcance de quien pide; con
   * `categoria`, sólo los de ese tema.
   */
  async marcarTodosLeidos(
    userId: string,
    distributorId: string | null,
    categoria?: CategoriaDeAviso,
  ): Promise<ReadAllResponseDto> {
    const qb = this.delAlcance(distributorId, userId).select(
      'n.notificationId',
    );
    this.filtrarLeidos(qb, userId, 'sin_leer');
    if (categoria) this.filtrarCategoria(qb, categoria);
    const pendientes = await qb.getMany();
    if (pendientes.length === 0) return { updated: 0 };

    // Una lectura por aviso, cada una por su cuenta: si otra solicitud ya marcó
    // alguno (abrirlo, otra pestaña), ése se saltea sin deshacer los demás ni
    // pisar la fecha en que se leyó primero. `insert` (no `save`) para que
    // nunca sea un UPDATE; igual pasa por el subscriber de auditoría.
    const ahora = new Date();
    let marcados = 0;
    for (const { notificationId } of pendientes) {
      try {
        await this.lecturas.insert({ notificationId, userId, readAt: ahora });
        marcados++;
      } catch (error) {
        if (codigoSqlDelError(error) !== UNICO_VIOLADO) throw error;
      }
    }
    return { updated: marcados };
  }

  /**
   * Los avisos que ve quien pide: los de su empresa (o los de la plataforma)
   * para todos y los dirigidos a él. Los dirigidos a otra persona, nunca.
   */
  private delAlcance(
    distributorId: string | null,
    userId: string,
  ): SelectQueryBuilder<AdminNotification> {
    const qb = this.avisos.createQueryBuilder('n');
    if (distributorId) {
      qb.where('n.distributorId = :distributorId', { distributorId });
    } else {
      qb.where('n.distributorId IS NULL');
    }
    qb.andWhere(
      '(n.recipientUserId IS NULL OR n.recipientUserId = :destinatario)',
      { destinatario: userId },
    );
    return qb;
  }

  /**
   * Sólo los avisos de un tema. `operations` es todo lo que no figura en otro
   * (incluso un tipo que el registro no conoce), así que se pide por exclusión.
   */
  private filtrarCategoria(
    qb: SelectQueryBuilder<AdminNotification>,
    categoria: CategoriaDeAviso,
  ): void {
    if (categoria === CATEGORIA_POR_OMISION) {
      qb.andWhere('n.kind NOT IN (:...tiposDeOtrosTemas)', {
        tiposDeOtrosTemas: tiposFueraDeLaOmision(),
      });
      return;
    }
    qb.andWhere('n.kind IN (:...tiposDelTema)', {
      tiposDelTema: tiposDeLaCategoria(categoria),
    });
  }

  private filtrarLeidos(
    qb: SelectQueryBuilder<AdminNotification>,
    userId: string,
    cuales: 'sin_leer' | 'leidos',
  ): void {
    const existe = `EXISTS (SELECT 1 FROM admin_notification_read r WHERE r.notification_id = n.notification_id AND r.user_id = :userId)`;
    qb.andWhere(cuales === 'sin_leer' ? `NOT ${existe}` : existe, { userId });
  }
}
