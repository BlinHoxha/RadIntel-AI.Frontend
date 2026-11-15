window.config = {
  routerBasename: '/',
  extensions: [],
  modes: [],
  showStudyList: false,
  showWarningMessageForCrossOrigin: false,
  showCPUFallbackMessage: false,
  showLoadingIndicator: true,
  maxNumberOfWebWorkers: 1,
  maxCacheSize: 67108864,
  // OHIF treats a prefetch limit of 0 as unset and used its default of 5 (measured, M07D-1); 1 is
  // the effective minimum. Context prefetch itself is switched off in bootstrap.js.
  maxNumRequests: { interaction: 2, thumbnail: 1, prefetch: 1 },
  defaultDataSourceName: 'dicomjson',
  dataSources: [
    {
      namespace: '@ohif/extension-default.dataSourcesModule.dicomjson',
      sourceName: 'dicomjson',
      configuration: {
        friendlyName: 'Synthetic RadIntel proof',
        name: 'radintel',
        imageRendering: 'wadouri',
        thumbnailRendering: 'wadouri',
        enableStudyLazyLoad: false,
      },
    },
  ],
};
