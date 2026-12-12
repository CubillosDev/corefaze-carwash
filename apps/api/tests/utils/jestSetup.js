// Restaura los jest.spyOn (como fijarReloj) para que no pasen de una prueba a otra.
afterEach(() => {
  jest.restoreAllMocks();
});
