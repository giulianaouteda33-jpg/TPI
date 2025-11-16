
const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs').promises;
const mysql = require('mysql2');
const bcrypt = require('bcrypt');
const crypto = require('crypto');

const app = express();

/* -------------------- Config & globals -------------------- */
const PORT = 3000;
const DATA_DIR = path.join(__dirname, '..', 'data');
const BOLETIN_FILE = path.join(DATA_DIR, 'boletin.json');
const USUARIOS_FILE = path.join(DATA_DIR, 'usuarios.json');

const ADMIN_SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 1 día
const adminSessions = new Map();

// MySQL pool (ajusta credenciales si las mueves a .env)
const pool = mysql.createPool({
  host: 'localhost',
  user: 'guevarahub',
  password: 'Gv4!nR2x#/Lp@Qz8',
  database: 'boletindigital',
}).promise();

/* quick connection test */
(async () => {
  try {
    const conn = await pool.getConnection();
    conn.release();
    console.log('✅ Conectado correctamente a MySQL');
  } catch (err) {
    console.warn('❌ No se pudo conectar a MySQL:', err && err.message ? err.message : err);
  }
})();

/* -------------------- Middlewares -------------------- */
app.use((req, res, next) => {
  try {
    console.log(new Date().toISOString(), req.method, req.originalUrl, 'Host:', req.headers.host);
  } catch (e) { /* ignore logging errors */ }
  next();
});

// Ajusta el origin según tu front-end
app.use(cors({
  origin: ['http://guevara.local','http://172.16.54.1:3000', 'http://172.16.54.1'],
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));

app.use(express.json());
// Sirve archivos estáticos si los tienes en una carpeta pública
app.use(express.static(path.join(__dirname, 'public')));

/* -------------------- Helpers I/O JSON -------------------- */
async function readJsonFile(filePath) {
  try {
    const txt = await fs.readFile(filePath, 'utf8');
    return JSON.parse(txt || '[]');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

async function writeJsonFile(filePath, data) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(data, null, 2), 'utf8');
}

/* -------------------- Boletin endpoints (archivo JSON) -------------------- */
app.post('/api/boletin', async (req, res) => {
  const { alumno, dni, materia, curso, notas, informe } = req.body || {};
  if (!alumno || !dni || !materia || !curso || !notas || !informe) {
    return res.status(400).json({ ok: false, error: 'Faltan campos obligatorios (alumno, dni, materia, curso, notas, informe)' });
  }
  try {
    const list = await readJsonFile(BOLETIN_FILE);
    const entry = {
      id: Date.now(),
      alumno: String(alumno),
      dni: String(dni),
      materia: String(materia),
      curso: String(curso),
      notas: String(notas),
      informe: String(informe),
      createdAt: new Date().toISOString()
    };
    list.push(entry);
    await writeJsonFile(BOLETIN_FILE, list);
    return res.json({ ok: true, entry });
  } catch (err) {
    console.error('Error guardando boletin:', err);
    return res.status(500).json({ ok: false, error: 'Error guardando datos' });
  }
});

app.get('/api/boletin', async (req, res) => {
  try {
    const list = await readJsonFile(BOLETIN_FILE);
    return res.json({ ok: true, data: list });
  } catch (err) {
    console.error('Error leyendo boletin:', err);
    return res.status(500).json({ ok: false, error: 'Error leyendo datos' });
  }
});

/* buscar boletin por DNI (intenta match directo en JSON; si no, intenta resolver nombre en BD) */
app.get('/api/boletin/alumno', async (req, res) => {
  try {
    const dni = (req.query.dni || '').toString().trim();
    if (!dni) return res.status(400).json({ ok: false, error: 'dni query param requerido' });

    const list = await readJsonFile(BOLETIN_FILE);
    const normalizeSimple = s => String(s || '').replace(/\s+/g, '').toLowerCase();

    const directMatches = list.filter(e => e.dni !== undefined && normalizeSimple(e.dni) === normalizeSimple(dni));
    if (directMatches.length) return res.json({ ok: true, data: directMatches });

    // Si no hay coincidencias directas, intentar resolver nombre desde BD o JSON usuarios
    let nombreAlumno = null;
    try {
      const sql = `SELECT \`NombreyApellido\`,\`usuario\`,\`DNI\` FROM \`usuarios\` WHERE \`DNI\` = ? OR \`usuario\` = ? OR REPLACE(\`DNI\`,' ','') = REPLACE(?,' ','') LIMIT 1`;
      const [rows] = await pool.query(sql, [dni, dni, dni]);
      if (rows && rows.length) {
        const found = rows[0];
        nombreAlumno = (found.NombreyApellido || found.usuario || '').toString().toLowerCase().trim();
      }
    } catch (e) {
      // si falla BD, fallback a JSON
      const users = await readJsonFile(USUARIOS_FILE);
      const u = users.find(x => (String(x.dni || x.DNI || '').replace(/\s+/g,'') === dni.replace(/\s+/g,'')) || (String(x.usuario || '').toLowerCase() === String(dni).toLowerCase()));
      if (u) nombreAlumno = (u.nombre || u.NombreyApellido || u.usuario || '').toString().toLowerCase().trim();
    }

    const normalizeName = s => String(s || '').toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/\s+/g, ' ').trim();
    let results = [];
    if (nombreAlumno) {
      const target = normalizeName(nombreAlumno);
      results = list.filter(e => {
        const a = normalizeName(e.alumno);
        return a === target || a.includes(target) || target.includes(a);
      });
    }

    return res.json({ ok: true, data: results });
  } catch (err) {
    console.error('Error buscando boletin por alumno:', err);
    return res.status(500).json({ ok: false, error: 'Error buscando boletin' });
  }
});

/* -------------------- Usuarios: registro, listado, borrado -------------------- */
app.post('/api/registro', async (req, res) => {
  const { nombre, dni, email, usuario, contrasena, curso, role } = req.body || {};
  if (!nombre || !email || !usuario || !contrasena || !role) {
    return res.status(400).json({ ok: false, error: 'Faltan campos obligatorios' });
  }

  //validar que el role sea uno de los permitidos
   const rolesPermitidos = ['alumno','alumnado', 'admin'];
   if (!rolesPermitidos.includes(role.toLowerCase())) {
     return res.status(400).json({
       ok: false,
       error: 'Rol no valido'
      });
    }
   try {
    const hashed = await bcrypt.hash(String(contrasena), 10);

    // comprueba duplicados
    const checkSql = 'SELECT `ID_Usuarios`,`NombreyApellido`,`DNI`,`Email`,`usuario` FROM `usuarios` WHERE `Usuario` = ? OR `Email` = ? OR `DNI` = ? LIMIT 1';
    const [rows] = await pool.query(checkSql, [String(usuario), String(email), String(dni || '')]);
    if (rows && rows.length) {
      const existing = rows[0];
      if (String(existing.usuario || '') === String(usuario)) return res.status(409).json({ ok: false, error: 'Nombre de usuario ya existe' });
      if (String(existing.Email || existing.email || '') === String(email)) return res.status(409).json({ ok: false, error: 'Email ya registrado' });
      if (String(existing.DNI || '') === String(dni)) return res.status(409).json({ ok: false, error: 'DNI ya registrado' });
      return res.status(409).json({ ok: false, error: 'Datos ya existen' });
    }

    const insertSql = 'INSERT INTO `usuarios` (`NombreyApellido`,`DNI`,`Email`,`usuario`,`Contraseña`,`Curso`, `role`) VALUES (?,?,?,?,?,?,?)';
    const [result] = await pool.query(insertSql, [String(nombre), String(dni || ''), String(email), String(usuario), String(hashed), String(curso || ''), String(role)]);
    return res.json({ ok: true, entry: { id: result.insertId, nombre, dni, email, usuario, curso, role } });
  } catch (err) {
    console.error('Error guardando registro:', err);
    return res.status(500).json({ ok: false, error: 'Error guardando datos', details: err.message });
  }
});

app.get('/api/usuarios', async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT * FROM `usuarios` ORDER BY `ID_Usuarios` DESC LIMIT 500');
    return res.json({ ok: true, data: rows });
  } catch (err) {
    console.error('Error leyendo usuarios:', err);
    try {
      const list = await readJsonFile(USUARIOS_FILE);
      return res.json({ ok: true, data: list });
    } catch (e) {
      return res.status(500).json({ ok: false, error: 'Error leyendo usuarios' });
    }
  }
});

app.delete('/api/usuarios/:id', async (req, res) => {
  const idParam = req.params.id;
  if (!idParam) return res.status(400).json({ ok: false, error: 'ID requerido' });
  const idNum = Number(idParam);

  try {
    // intenta soft-delete en BD
    const [result] = await pool.query('UPDATE `usuarios` SET `Activo` = 0 WHERE `ID_Usuarios` = ? LIMIT 1', [idNum]);
    if (result && result.affectedRows) return res.json({ ok: true, softDeleted: true });

    // si no afectó filas, devuelve 404
    return res.status(404).json({ ok: false, error: 'Usuario no encontrado' });
  } catch (err) {
    // si falla por columna faltante, intenta crear la columna y reintentar
    if (err && (err.code === 'ER_BAD_FIELD_ERROR' || /Unknown column/.test(err.message))) {
      try {
        await pool.query('ALTER TABLE `usuarios` ADD COLUMN `Activo` TINYINT(1) DEFAULT 1');
        const [r2] = await pool.query('UPDATE `usuarios` SET `Activo` = 0 WHERE `ID_Usuarios` = ? LIMIT 1', [idNum]);
        if (r2 && r2.affectedRows) return res.json({ ok: true, softDeleted: true });
        return res.status(404).json({ ok: false, error: 'Usuario no encontrado' });
      } catch (e) {
        console.error('Error alter/update usuario:', e);
        return res.status(500).json({ ok: false, error: 'Error actualizando usuario en BD', details: e.message });
      }
    }
    console.error('Error eliminando usuario:', err);
    return res.status(500).json({ ok: false, error: 'Error eliminando usuario' });
  }
});

/* -------------------- Login (genera token admin cuando corresponde) -------------------- */
app.post('/api/login', async (req, res) => {
  const { usuario, contrasena } = req.body || {};

  if (!usuario || !contrasena) {
    return res.status(400).json({ ok: false, error: 'Usuario y contraseña requeridos' });
  }

  try {
    const [rows] = await pool.query('SELECT * FROM `usuarios` WHERE `usuario` = ? LIMIT 1', [String(usuario)]);

    if (!rows.length) {
      return res.status(401).json({ ok: false, error: 'Usuario no encontrado' });
    }

    const dbUser = rows[0];
    const dbPass = dbUser.Contraseña || dbUser.contrasena || dbUser.password || '';
    const match = await bcrypt.compare(String(contrasena), String(dbPass));

    if (!match) {
      return res.status(401).json({ ok: false, error: 'Contraseña incorrecta' });
    }

    // Validación del estado del usuario
    const estado = dbUser.Estado || 'pendiente';
    if (estado !== 'aprobado') {
      return res.status(403).json({ 
        ok: false, 
        error: 'Tu cuenta está pendiente de aprobación. Contacta al administrador.' 
      });
    }

    //Obtener role del usuario
    const role = dbUser.role || dbUser.Role || dbUser.rol;

    //Verificar que el role existe
    if(!role) {
     return res.status(500).json({
      ok: false,
      error: 'Rol no definido'
     });
    }


    // Limpiar datos sensibles antes de enviar
    const { Contraseña: _a, contrasena: _b, password: _c, ...userSafe } = dbUser;

    // Generar token de sesión
    const token = crypto.randomBytes(24).toString('hex');
    const expires = Date.now() + ADMIN_SESSION_TTL_MS;
    adminSessions.set(token, { usuario: userSafe.usuario, role: role, expires, userId: dbUser.ID_Usuarios });

    return res.json({ ok: true, user: userSafe, token: token, role: role });

  } catch (err) {
    console.error('Error en login:', err);
    return res.status(500).json({ ok: false, error: 'Error en el servidor' });
  }
});

app.get('/', (req, res) => {
  res.send('Servidor Node.js funcionando');
});

/* ----------------------Endpoint para eliminar registro del boletin ...........*/
app.delete('/api/boletin/:id', async (req, res) => {
  try {
    const { id } = req.params;

   if(!id) {
    return res.status(400).json({
     ok: false,
     error: 'ID del registro requerido' 
     });
   }

   //Leer el archivo actual del boletin
    const list = await readJsonFile(BOLETIN_FILE);

   //Buscar el indice del registro a eliminar
    const recordIndex = list.findIndex(item => item.id == id);

    if (recordIndex === -1) {
    return res.status(404).json({
     ok: false,
     error: 'Registro no encontrado'
     });
   }

    //Eliminar el registro del array
    const deleteRecord = list.splice(recordIndex, 1)[0];
    //Guardar el array actualizado
     await writeJsonFile(BOLETIN_FILE, list);

     return res.json({
      ok: true,
      message: 'Registro eliminado correctamente',
      deleteId: id,
      deleteRecord: deleteRecord
    });

  } catch (err) {
    console.error('Error eliminado registro del boletin:', err);
    return res.status(500).json({
    ok: false,
    error: 'Error interno del servidor al eliminar registro'
   });
  }

 });
 /* -------------------- Notas endpoints (MySQL tabla) -------------------- */
 app.post('/api/notas', async (req, res) => {
  const { alumno, dni, materia, curso, notas, informe } = req.body || {};

  try{
   const [materiaRows] = await pool.query(
     'SELECT ID_Materias FROM materias WHERE Nombremateria = ?',
      [materia]
    );

     if(materiaRows.length === 0) {
      return res.status(400).json({ ok:false, error: 'Materia no encontrada' });

     }

     const ID_Materias = materiaRows[0].ID_Materias;


  //Insertar en la tabla notas

    const [result] = await pool.query(
      `INSERT INTO notas (
        Nota, Id_alumno, ID_Materias,alumno_nombre, 
         alumno_dni, materias_nombre, curso, tipo_informe, fecha_carga
      ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, NOW())`,
      [notas,ID_Materias, alumno, dni, materia, curso, informe]
    );

    return res.json({ 
      ok: true, 
      entry: { 
        id: result.insertId,
        alumno_nombre: alumno,
        alumno_dni: dni,
        materias_nombre: materia,
        curso: curso,
        nota: notas,
        tipo_informe: informe
      }
    });

  } catch (err) {
    console.error('Error:', err);
    return res.status(500).json({ ok: false, error: err.message });
  }
});

//Aprobar usuario
app.put('/api/usuarios/:id/approve', async (req, res) => {
  try {
    const userId = req.params.id;

    const [result] = await pool.execute(
      'UPDATE usuarios SET Estado = "aprobado" WHERE ID_Usuarios = ?',
      [userId]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ ok: false, error: 'Usuario no encontrado'});
    }

    res.json({ ok: true, message: 'Usuario aprobado correctamente'});
  } catch (error) {
    console.error('Error aprobando usuario:', error);
    res.status(500).json({ ok: false, error: 'Error interno del servidor' });
  }
});


//Rechazar usuario
app.put('/api/usuarios/:id/reject', async (req, res) => {
  try {
    const userId = req.params.id;

    const [result] = await pool.execute(
      'UPDATE usuarios SET Estado = "rechazado" WHERE ID_Usuarios = ?',
      [userId]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ ok: false, error: 'Usuario no encontrado' });
    }

    res.json({ ok: true, message: 'Usuario rechazado correctamente' });
  } catch (error) {
    console.error('Error rechazando usuario:', error);
    res.status(500).json({ ok: false, error: 'Error interno del servidor' });
  }
});
/* -------------------- Start server -------------------- */
app.listen(PORT, '0.0.0.0', () => {
  console.log(`Servidor corriendo en http://0.0.0.0:${PORT}`);
});
