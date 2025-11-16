document.getElementById("btnIngresar").addEventListener("click", () => {
  const form = document.getElementById("registerForm");
  if (form) {
    form.reset(); 
  }
  window.location.href = "grupos.html";
});
function cargarNota() {
  // Obtener los valores del formulario
  const nombre = document.querySelector('input[type="text"]').value;
  const curso = document.getElementById('curso').value;
  const materia = document.getElementById('materia').value;
  const nota = document.getElementById('notas').value;
  const informe = document.getElementById('informe').value;

  // Mostrar los valores en la sección de resultado
  const resultadoDiv = document.getElementById('resultado');
  resultadoDiv.innerHTML = `
    <h3>Resumen de la nota cargada:</h3>
    <p><strong>Nombre:</strong> ${nombre}</p>
    <p><strong>Curso:</strong> ${curso}</p>
    <p><strong>Materia:</strong> ${materia}</p>
    <p><strong>Nota:</strong> ${nota}</p>
    <p><strong>Informe:</strong> ${informe}</p>
  `;
}