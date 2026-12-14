import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ModuleRef } from '@nestjs/core';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { EmailTransportPort } from '../../email/ports/email-transport.port';
import { ResendEmailTransport } from '../../email/infrastructure/resend-email.transport';
import { OsrmTableMatrixAdapter } from '../../routes/osrm-table.adapter';
import { S3Service } from '../../s3/s3.service';
import type { Integracion } from './integraciones';

/**
 * ¿Está configurada cada integración? Una integración sin clave, o servida por
 * un adaptador falso, no cuenta llamadas ni se sondea: su estado es
 * `not_configured`. Los adaptadores se buscan en la aplicación al preguntar (no
 * se inyectan) para que el monitoreo no dependa de los módulos de cada uno.
 */
@Injectable()
export class IntegracionesConfiguradas {
  constructor(
    private readonly moduleRef: ModuleRef,
    private readonly config: ConfigService,
    @InjectDataSource() private readonly db: DataSource,
  ) {}

  async estaConfigurada(integracion: Integracion): Promise<boolean> {
    switch (integracion) {
      case 'osrm':
        return this.buscar(OsrmTableMatrixAdapter)?.estaConfigurado() ?? false;
      case 'resend': {
        const transporte = this.buscar(EmailTransportPort);
        return (
          transporte instanceof ResendEmailTransport &&
          transporte.estaConfigurado()
        );
      }
      case 's3':
        return this.buscar(S3Service) !== null;
      case 'document_reader':
        return Boolean(this.config.get<string>('ANTHROPIC_API_KEY'));
      case 'mercadopago':
        return (
          Boolean(this.config.get<string>('MP_ACCESS_TOKEN')) ||
          (await this.hayCuentaPropia())
        );
      default:
        // Firebase (sus claves son obligatorias al arrancar), Redis y Postgres.
        return true;
    }
  }

  /** El adaptador de la aplicación, o `null` si ese módulo no está cargado. */
  buscar<T>(token: abstract new (...args: never[]) => T): T | null {
    try {
      return this.moduleRef.get<T>(token as never, { strict: false });
    } catch {
      return null;
    }
  }

  private async hayCuentaPropia(): Promise<boolean> {
    const filas = await this.db.query<Array<{ ok: number }>>(
      `SELECT 1 AS ok FROM "distributor_mercadopago_credentials" WHERE "active" = true LIMIT 1`,
    );
    return filas.length > 0;
  }
}
