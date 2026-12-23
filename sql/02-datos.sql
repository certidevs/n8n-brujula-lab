-- Datos sintéticos de Brújula. Todo es inventado.
--
-- Los productos y su precio coinciden con datos/productos.csv del brujula.zip
-- que ya tiene el alumno, así que el CSV de práctica y el catálogo del
-- laboratorio se hablan sin conversiones raras.

BEGIN;

INSERT INTO tienda (codigo, nombre, ciudad) VALUES
  ('SOM', 'Brújula Somport', 'Canfranc'),
  ('CAN', 'Brújula Cañada Real', 'Madrid'),
  ('PIR', 'Brújula Pirineos', 'Huesca')
ON CONFLICT (codigo) DO NOTHING;

INSERT INTO producto (referencia, nombre, categoria, precio, coste, stock, umbral_reposicion) VALUES
  ('101', 'Botas Aneto',                 'Calzado',    129.90,  70.15,   3, 5),
  ('102', 'Botas Teide',                 'Calzado',    164.50,  92.12,  18, 5),
  ('109', 'Forro polar Gredos',          'Ropa',        49.95,  20.98,   2, 8),
  ('115', 'Calcetines Siete Picos',      'Ropa',        12.95,   4.53,  64, 20),
  ('117', 'Mochila Peñalara 35 L',       'Mochilas',    84.90,  44.15,   4, 6),
  ('121', 'Tienda Cabrales 2P',          'Acampada',   189.00, 111.51,   2, 3),
  ('124', 'Esterilla Bujaruelo',         'Acampada',    39.95,  19.18,  11, 6),
  ('129', 'Batería solar Ruta',          'Electrónica', 69.00,  54.51,   1, 4),
  ('131', 'Bastones Veleta',             'Accesorios',  46.50,  21.86,  27, 10),
  ('132', 'Cantimplora Cinca',           'Accesorios',  18.90,   7.18,   9, 12),
  ('133', 'Cantimplora térmica Ésera',   'Accesorios',  29.90,  12.26,   6, 10),
  ('135', 'Mapa plegable Pirineos',      'Accesorios',  13.50,   7.02,  41, 15)
ON CONFLICT (referencia) DO NOTHING;

INSERT INTO politica (id, titulo, texto, vigente) VALUES
  ('POL-DEV-01', 'Devoluciones',
   'Las devoluciones se aceptan durante 30 días desde la entrega presentando el ticket de compra. El producto debe estar sin uso y con su embalaje. El reembolso va al mismo medio de pago en un plazo de 5 días hábiles.', true),
  ('POL-STOCK-01', 'Reposición de tienda',
   'Una tienda pide reposición cuando el stock de una referencia baja de su umbral. El pedido entra en revisión humana si supera 500 EUR de importe total.', true),
  ('POL-ALB-01', 'Albaranes sin recibir',
   'Si un pedido figura como entregado y la tienda no lo ha recibido, se abre una incidencia en 48 horas. Brújula responde en 3 días hábiles con el partes del transporte.', true),
  ('POL-CAMP-01', 'Cancelación de campañas',
   'Las campañas de temporada se cancelan hasta 15 días antes de la fecha de entrega acordada. Después se factura el 50 % de las unidades ya preparadas.', false)
ON CONFLICT (id) DO NOTHING;

COMMIT;
