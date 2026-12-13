import {
  Injectable,
  BadRequestException,
  HttpException,
  Logger,
} from '@nestjs/common';
import { leerConfiguracionDePlataforma } from '../common/config/plataforma.config';
import { auth } from 'firebase-admin';
import { FirebaseAuthPort } from '../firebase/ports/firebase-auth.port';
import type { EntityManager } from 'typeorm';
import { UsersService } from '../users/users.service';
import { RedisService } from '../redis/redis.service';
import { EmailSenderPort } from './ports/email-sender.port';
import {
  DatosDePlantilla,
  EmailTemplateProvider,
} from './email-template.provider';
import {
  EmailCambiadoResponseDto,
  PruebaDeEmailResponseDto,
} from './dto/email-response.dto';
import {
  errorCode,
  errorMessage,
  errorStatus,
} from '../common/errors/error-message';
import { enmascararCorreo } from '../notification-log/domain/aviso';
import { EnlacesDeLaApp } from './enlaces-de-la-app';
import { marcaDePlataforma } from './layout/marca-de-correo';
import { esDatoDeCredencialValido } from './credencial-de-correo';

/** `code` del error de `contenidoConCredencial` cuando la plantilla no existe: reintentar no lo arregla. */
export const CODIGO_DE_PLANTILLA_INVALIDA = 'invalid_template';

/** Tipo (`email_outbox.type`) del correo con el enlace de acceso de un administrador de empresa. */
export const TIPO_DE_CORREO_DE_ACCESO = 'COMPANY_ADMIN_ACCESS';

/** Respuesta del pedido de reseteo, exista o no la cuenta. */
const MENSAJE_DE_RESETEO =
  'Si el correo existe, te enviamos un enlace para restablecer la contraseña';

/**
 * Orquestador de emails transaccionales (reset de password, cambio de
 * email, welcome). Ya NO conoce el SDK de Resend (habla contra
 * `EmailSenderPort`) ni carga con el HTML de los templates (delegado a
 * `EmailTemplateProvider`).
 *
 * Rate-limit y cache de links viven en Redis (vía `RedisService`), no en
 * `Map`s en memoria del proceso: antes, con más de una instancia corriendo,
 * cada pod tenía su propio estado y el rate-limit real era
 * `MAX_REQUESTS_PER_HOUR * cantidad_de_pods`. Con Redis el estado es
 * compartido y el TTL lo maneja Redis solo (no hace falta un `setInterval`
 * de limpieza).
 */
@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);

  /** TTL del cache de links de reset (segundos). Mismo valor que el TTL en memoria original (30 min). */
  private readonly CACHE_TTL_SEC = 30 * 60;

  /** Ventana y tope del rate-limit por email+operación. Mismos valores que el tracker en memoria original. */
  private readonly MAX_REQUESTS_PER_WINDOW = 10;
  private readonly TRACKING_WINDOW_SEC = 60 * 60;

  constructor(
    private readonly usersService: UsersService,
    private readonly firebaseAuth: FirebaseAuthPort,
    private readonly redisService: RedisService,
    private readonly emailSender: EmailSenderPort,
    private readonly templates: EmailTemplateProvider,
    private readonly enlaces: EnlacesDeLaApp,
  ) {}

  private async checkRateLimit(
    email: string,
    operation: string,
  ): Promise<void> {
    const key = `email:ratelimit:${email}:${operation}`;
    const count = await this.redisService.incrWithExpire(
      key,
      this.TRACKING_WINDOW_SEC,
    );

    if (count > this.MAX_REQUESTS_PER_WINDOW) {
      throw new BadRequestException(
        'Demasiados intentos: probá de nuevo más tarde',
      );
    }
  }

  private linkCacheKey(email: string): string {
    return `email:link-cache:reset:${email}`;
  }

  private async generatePasswordResetLink(email: string): Promise<string> {
    const cacheKey = this.linkCacheKey(email);
    const cached = await this.redisService.get(cacheKey);

    if (cached) {
      return cached;
    }

    try {
      const link = await this.firebaseAuth.generatePasswordResetLink(email, {
        url: this.enlaces.accionDeCuenta,
        handleCodeInApp: true,
      });

      await this.redisService.setex(cacheKey, this.CACHE_TTL_SEC, link);

      return link;
    } catch (error) {
      if (errorMessage(error).includes('TOO_MANY_ATTEMPTS_TRY_LATER')) {
        if (cached) {
          return cached;
        }

        throw new BadRequestException(
          'Demasiados intentos de recuperar la contraseña: probá de nuevo en unos minutos',
        );
      }

      // El detalle de Firebase queda en el log: al llamante no le sirve y
      // describe la configuración del proyecto (H-67).
      this.logger.error(
        `No se pudo generar el link de reseteo: ${errorMessage(error)}`,
      );
      throw new BadRequestException(
        'No se pudo generar el enlace de recuperación',
      );
    }
  }

  private async verifyIdToken(idToken: string): Promise<auth.DecodedIdToken> {
    try {
      return await this.firebaseAuth.verifyIdToken(idToken);
    } catch {
      throw new BadRequestException('Token inválido');
    }
  }

  private async updateUserEmail(uid: string, newEmail: string): Promise<void> {
    try {
      await this.firebaseAuth.updateUser(uid, { email: newEmail });
    } catch (error) {
      if (errorCode(error) === 'auth/email-already-exists') {
        throw new BadRequestException('El correo nuevo ya está en uso');
      }
      this.logger.error(
        `No se pudo actualizar el correo en Firebase: ${errorMessage(error)}`,
      );
      throw new BadRequestException('No se pudo actualizar el correo');
    }
  }

  async sendPasswordResetEmail(email: string): Promise<{ message: string }> {
    await this.checkRateLimit(email, 'password_reset');

    try {
      const user = await this.usersService.findOneByEmail(email);
      // El enlace se genera ya (y queda en el caché de 30 min) para que un fallo
      // de Firebase llegue al usuario; la cola no lo guarda: lo regenera al enviar.
      const resetLink = await this.generatePasswordResetLink(email);

      await this.sendEmail({
        to: email,
        template: 'password-reset',
        data: {
          resetLink,
          email,
        },
        credencial: { params: { email }, recipientUserId: user.userId },
      });

      return { message: MENSAJE_DE_RESETEO };
    } catch (error) {
      // Mismo mensaje exista o no la cuenta: no se revela qué correos tienen
      // cuenta (H-68).
      if (errorStatus(error) === 404) {
        return { message: MENSAJE_DE_RESETEO };
      }
      if (error instanceof HttpException) throw error;
      this.logger.error(
        `No se pudo enviar el correo de recuperación: ${errorMessage(error)}`,
      );
      throw new BadRequestException(
        'No se pudo enviar el correo de recuperación',
      );
    }
  }

  async changeEmail(
    currentEmail: string,
    newEmail: string,
    idToken: string,
  ): Promise<EmailCambiadoResponseDto> {
    try {
      const decodedToken = await this.verifyIdToken(idToken);

      if (decodedToken.email !== currentEmail) {
        throw new BadRequestException(
          'El token no corresponde al correo actual',
        );
      }

      try {
        await this.usersService.findOneByEmail(newEmail);
        throw new BadRequestException('El correo nuevo ya está en uso');
      } catch (error) {
        if (errorStatus(error) !== 404) throw error;
      }

      const user = await this.usersService.findOneByEmail(currentEmail);

      await this.updateUserEmail(decodedToken.uid, newEmail);

      await this.usersService.cambiarEmail(user.userId, newEmail);

      // El correo ya cambió en Firebase y en la base: si no se pueden encolar los
      // avisos, el cambio no se deshace. Queda en el log de errores (límite: este
      // flujo no tiene una transacción donde encolarlos).
      try {
        await this.sendEmailChangeNotifications(
          currentEmail,
          newEmail,
          user.fullName,
        );
      } catch {
        // `sendEmail` ya dejó el error en el log.
      }

      return {
        message: 'Correo actualizado: verificá tu nueva dirección',
        newEmail,
      };
    } catch (error) {
      if (error instanceof HttpException) {
        // El usuario que no existe se informa como dato inválido, igual que siempre.
        if (error.getStatus() === 404) {
          throw new BadRequestException(error.message);
        }
        throw error;
      }
      this.logger.error(`No se pudo cambiar el correo: ${errorMessage(error)}`);
      throw new BadRequestException('No se pudo cambiar el correo');
    }
  }

  private async sendEmailChangeNotifications(
    oldEmail: string,
    newEmail: string,
    displayName?: string,
  ): Promise<void> {
    await this.sendEmail({
      to: newEmail,
      template: 'email-verification',
      data: {
        displayName: displayName || 'Usuario',
      },
    });

    await this.sendEmail({
      to: oldEmail,
      template: 'email-change-notification',
      data: {
        displayName: displayName || 'Usuario',
        newEmail,
      },
    });
  }

  /** El asunto, el HTML y el texto plano los arma la plantilla con la marca de la plataforma. */
  private async sendEmail(emailData: {
    to: string;
    template: string;
    data: DatosDePlantilla;
    /** Sólo si el asunto no es el de la plantilla (la prueba del servicio). */
    subject?: string;
    /** El correo lleva una credencial: ante un fallo no se vuelca el mensaje del proveedor. */
    sinDetalleDelError?: boolean;
    /**
     * El correo lleva un enlace de un solo uso: la cola guarda la plantilla y
     * estos datos (nunca el enlace) y lo regenera al enviar.
     */
    credencial?: { params: Record<string, unknown>; recipientUserId?: string };
    /** La transacción del llamador: el correo se encola junto con el hecho que lo origina. */
    manager?: EntityManager;
    /** Tipo, empresa y clave propios del aviso (por omisión, el tipo sale de la plantilla). */
    registro?: { type: string; distributorId?: string };
    dedupeKey?: string;
  }): Promise<void> {
    try {
      const correo = this.templates.renderCorreo(
        emailData.template,
        emailData.data,
      );
      const registro = {
        type: emailData.template.toUpperCase().replace(/[^A-Z0-9]+/g, '_'),
        ...emailData.registro,
        ...(emailData.credencial?.recipientUserId
          ? { recipientUserId: emailData.credencial.recipientUserId }
          : {}),
      };

      if (emailData.credencial) {
        await this.emailSender.send({
          to: emailData.to,
          subject: emailData.subject ?? correo.asunto,
          html: '',
          credencial: {
            template: emailData.template,
            params: emailData.credencial.params,
          },
          registro,
          ...(emailData.manager ? { manager: emailData.manager } : {}),
          ...(emailData.dedupeKey ? { dedupeKey: emailData.dedupeKey } : {}),
        });
        return;
      }
      await this.emailSender.send({
        to: emailData.to,
        subject: emailData.subject ?? correo.asunto,
        html: correo.html,
        text: correo.text,
        registro,
        ...(emailData.manager ? { manager: emailData.manager } : {}),
        ...(emailData.dedupeKey ? { dedupeKey: emailData.dedupeKey } : {}),
      });
    } catch (error) {
      // Encolar sólo falla si la base falla: ahí el correo no quedó guardado y
      // nadie lo va a reintentar, así que el fallo le llega a quien lo pidió
      // (el HTTP responde error; el listener lo deja en el log de errores) en
      // lugar de tragárselo. Sin el correo completo en el log.
      this.logger.error(
        `No se pudo encolar el correo "${emailData.template}" a ${enmascararCorreo(emailData.to)}` +
          (emailData.sinDetalleDelError ? '' : `: ${errorMessage(error)}`),
      );
      throw error;
    }
  }

  /**
   * El correo con el link de verificación de Firebase, para quien acaba de
   * registrarse. El alta le pasa su `manager`: así la fila de la cola sólo
   * existe si también confirmó el usuario. Se encola con la plantilla y el
   * nombre (el link es una credencial de un solo uso y no se guarda: lo genera
   * la cola al enviar, con reintentos si Firebase o el envío fallan).
   */
  async sendVerificationEmail(
    email: string,
    displayName: string,
    manager?: EntityManager,
    recipientUserId?: string,
  ): Promise<void> {
    await this.sendEmail({
      to: email,
      template: 'email-verification',
      data: { displayName },
      sinDetalleDelError: true,
      credencial: { params: { displayName }, recipientUserId },
      manager,
    });
  }

  /**
   * El correo al primer administrador de una empresa recién dada de alta, con
   * el enlace para crear su contraseña (nunca una contraseña). Se encola con
   * el `manager` del alta: si el alta no se confirma, el correo tampoco existe.
   * Sólo se guardan el nombre, la empresa y el slug; el enlace lo genera la
   * cola al enviar. Un nombre que la cola rechazaría (parece un token) no viaja:
   * el correo sale igual, con el saludo genérico.
   */
  async encolarAltaDeEmpresa(
    manager: EntityManager,
    alta: {
      to: string;
      displayName: string;
      companyName: string;
      slug: string;
      distributorId: string;
      recipientUserId: string;
    },
  ): Promise<void> {
    const params = Object.fromEntries(
      Object.entries({
        displayName: alta.displayName,
        companyName: alta.companyName,
        slug: alta.slug,
      }).filter(([clave, valor]) => esDatoDeCredencialValido(clave, valor)),
    );
    await this.sendEmail({
      to: alta.to,
      template: 'company-onboarding',
      data: { displayName: alta.displayName, companyName: alta.companyName },
      sinDetalleDelError: true,
      credencial: { params, recipientUserId: alta.recipientUserId },
      manager,
      registro: {
        type: 'COMPANY_ONBOARDING',
        distributorId: alta.distributorId,
      },
      dedupeKey: `company-onboarding:${alta.distributorId}`,
    });
  }

  /**
   * El correo con el enlace para crear (o volver a crear) la contraseña de un
   * administrador de una empresa, pedido por la plataforma. Igual que el del
   * alta: se encola con el `manager` del llamador, guarda sólo el nombre, la
   * empresa y el slug, y el enlace lo genera la cola al enviar. Cada pedido
   * lleva su propia clave: el límite de uno cada 5 minutos lo pone quien llama.
   */
  async encolarAccesoDeAdministrador(
    manager: EntityManager,
    acceso: {
      to: string;
      displayName: string;
      companyName: string;
      slug: string;
      distributorId: string;
      recipientUserId: string;
      pedidoId: string;
    },
  ): Promise<void> {
    const params = Object.fromEntries(
      Object.entries({
        displayName: acceso.displayName,
        companyName: acceso.companyName,
        slug: acceso.slug,
      }).filter(([clave, valor]) => esDatoDeCredencialValido(clave, valor)),
    );
    await this.sendEmail({
      to: acceso.to,
      template: 'company-admin-access',
      data: {
        displayName: acceso.displayName,
        companyName: acceso.companyName,
      },
      sinDetalleDelError: true,
      credencial: { params, recipientUserId: acceso.recipientUserId },
      manager,
      registro: {
        type: TIPO_DE_CORREO_DE_ACCESO,
        distributorId: acceso.distributorId,
      },
      dedupeKey: `company-admin-access:${acceso.recipientUserId}:${acceso.pedidoId}`,
    });
  }

  /**
   * El correo de un envío con credencial, armado en el momento de enviar: genera
   * el enlace con Firebase (el de reseteo reusa el caché de 30 min) y renderiza
   * la plantilla. Lo usa el trabajador de la cola; el enlace nunca se guarda.
   */
  async contenidoConCredencial(
    template: string,
    email: string,
    params: Record<string, unknown>,
  ): Promise<{ asunto: string; html: string; text: string }> {
    const displayName =
      typeof params.displayName === 'string' ? params.displayName : 'Usuario';
    let data: DatosDePlantilla;
    if (template === 'password-reset') {
      data = { email, resetLink: await this.generatePasswordResetLink(email) };
    } else if (template === 'email-verification') {
      data = {
        displayName,
        verificationLink: await this.firebaseAuth.generateEmailVerificationLink(
          email,
          { url: this.enlaces.accionDeCuenta, handleCodeInApp: true },
        ),
      };
    } else if (
      template === 'company-onboarding' ||
      template === 'company-admin-access'
    ) {
      // El enlace es el de reseteo de Firebase (la cuenta nace sin contraseña)
      // y vuelve al ingreso de la empresa. No se cachea: cada envío trae el suyo.
      const loginUrl =
        typeof params.slug === 'string'
          ? this.enlaces.panel(`d/${params.slug}/ingresar`)
          : this.enlaces.inicio;
      data = {
        displayName,
        companyName:
          typeof params.companyName === 'string'
            ? params.companyName
            : undefined,
        loginUrl,
        setPasswordLink: await this.firebaseAuth.generatePasswordResetLink(
          email,
          { url: loginUrl },
        ),
      };
    } else {
      throw Object.assign(
        new Error(`La plantilla "${template}" no lleva credencial`),
        { code: CODIGO_DE_PLANTILLA_INVALIDA },
      );
    }
    return this.templates.renderCorreo(template, data);
  }

  /** Se encola dentro de la transacción del alta cuando recibe su `manager`. */
  async sendWelcomeEmail(
    email: string,
    displayName: string,
    manager?: EntityManager,
  ): Promise<void> {
    await this.sendEmail({
      to: email,
      template: 'welcome',
      data: {
        displayName,
        supportEmail:
          leerConfiguracionDePlataforma(process.env).supportEmail ?? undefined,
      },
      manager,
    });
  }

  async testEmailService(email: string): Promise<PruebaDeEmailResponseDto> {
    try {
      const resetLink1 = await this.generatePasswordResetLink(email);
      const resetLink2 = await this.generatePasswordResetLink(email);

      let emailSent = false;
      let resendStatus = 'not_attempted';

      try {
        await this.sendEmail({
          to: email,
          subject: `Correo de prueba de ${marcaDePlataforma().nombre}`,
          template: 'email-verification',
          data: {
            displayName: 'Usuario de prueba',
          },
        });

        emailSent = true;
        resendStatus = 'sent';
      } catch (emailError) {
        this.logger.warn(
          `El servicio de correo falló en la prueba: ${errorMessage(emailError)}`,
        );
        resendStatus = `failed: ${errorMessage(emailError)}`;
      }

      return {
        success: true,
        message: 'El servicio de correo funciona correctamente',
        emailSent,
        resendStatus,
        cacheStats: {
          cacheEnabled: true,
          resetLinksEqual: resetLink1 === resetLink2,
        },
      };
    } catch (error) {
      this.logger.error(
        `Falló la prueba del servicio de correo: ${errorMessage(error)}`,
      );
      return {
        success: false,
        message: 'El servicio de correo falló',
      };
    }
  }
}
