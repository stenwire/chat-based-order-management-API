import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { API_PREFIX, configureApp } from './app.setup';

async function bootstrap() {
  const app = await configureApp(await NestFactory.create(AppModule));

  const config = new DocumentBuilder()
    .setTitle('CheckIt Task')
    .setDescription('The Order API')
    .setVersion('0.1')
    .addBearerAuth()
    .build();

  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup(`${API_PREFIX}/docs`, app, document);

  await app.listen(process.env.PORT ?? 3000);
}
bootstrap();
