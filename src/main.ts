import {FastMCP} from "fastmcp";
import {z} from "zod";
import {PdfReader} from "pdfreader";


const instructions = `
The Server can search and retrieve documents from various repositories.
Usually you will first look up available repositories with list_repositories, 
then search for documents with search_documents.
You can then retrieve metadata with get_document_metadata which will give you more information about the document.
You can retrieve the associated PDFs with get_pdfs_of_document.
Finally you can extract the text content of a PDF with get_pdf_content.
`;

const server = new FastMCP({
  name: "My Server",
  version: "0.0.1",
  instructions
});


const SERVER_REGISTRY = [
  {
    name: "OpenAgrar",
    url: "https://www.openagrar.de",
    description: "OpenAgrar is a repository for agricultural sciences, providing access to academic papers and research data.",
  },
  {
    name: "intRechtDok",
    url: "https://intrechtdok.de",
    description: "As the first subject-specific repository for law in Germany, intRechtDok is committed to the goal of permanently ensuring open and free access to quality-assured original scholarly contributions in a wide variety of media formats, secondary publications and research data from all areas of international and interdisciplinary legal research.",
  },
  {
    name: "LeoPARD",
    url: "https://leopard.tu-braunschweig.de/",
    description: "The LeoPARD at TU Braunschweig enables researchers to publish research results as primary or secondary publications together with their associated research data. In addition, it provides numerous digitized works from the university library’s legacy holdings and other valuable items from special collections for research purposes."
  },
  {
    name: "perspectivia",
    url: "https://perspectivia.net/",
    description: "The digital publishing platform perspectivia.net is an international, cross-era and interdisciplinary portal for humanities publications. As part of the research infrastructure of the Max Weber Foundation — German Humanities Institutes Abroad, publications and research data published by the institutes and their cooperation partners are made freely accessible here. The Max Weber Foundation is committed to the principles of open access and supports the transformation of the humanities toward open science."
  }

];


function getRepositoryURL(repository: string) {
  const repositoryInfo = SERVER_REGISTRY.find(repo => repo.name === repository);
  if (!repositoryInfo) {
    throw new Error(`Repository ${repository} not found`);
  }

  return repositoryInfo.url;
}


server.addTool({
  name: "list_repositories",
  description: "List available document repositories",
  parameters: z.object({}),
  execute: async () => {
    return JSON.stringify(SERVER_REGISTRY.map(repo => ({
      name: repo.name,
      url: repo.url,
      description: repo.description
    })));
  }
});

server.addTool({
  name: "search_documents",
  description: "Search for documents e.G. academic papers",
  parameters: z.object({
    repository: z.string().describe("The name of the repository to search in"),
    query: z.string().describe("The search query (it should only contain keywords, no stopwords, no advanced search syntax)"),
  }),
  execute: async (parameters, {log}) => {
    const {repository, query} = parameters;

    const repositoryURL = getRepositoryURL(repository);

    const apiUrl = repositoryURL + "/api/v1/search";

    const defaultParams = {
      wt: "json"
    };

    const betterQuery = query.split(" ")
    .map(term => `content:${term}`)
    .join(" AND ");

    // 2. Search for PDFs that match the query
    const pdfQueryParams = [
      "objectType:data_file",
      "stream_content_type:application/pdf",
      `(${betterQuery})`,
    ];

    const pdfSearchParams = new URLSearchParams({
      ...defaultParams,
      q: pdfQueryParams.join(" AND "),
      rows: "20",
      fl: "returnId", // Only fetch the returnId field to find related objects
    });

    log.info(`Fetching Return IDs: ${apiUrl}?${pdfSearchParams.toString()}`);

    const pdfResponse = await fetch(`${apiUrl}?${pdfSearchParams.toString()}`);
    const pdfData = await pdfResponse.json();

    // Extract unique returnIds from PDF results
    const returnIds = new Set<string>();
    pdfData.response.docs.forEach((doc: any) => {
      if (doc.returnId) {
        returnIds.add(doc.returnId);
      }
    });


    // 2. Search for documents with the returnIds
    const documentQueryParams = [
      "objectType:mods",
      "id:" + Array.from(returnIds).map(id => `"${id}"`).join(" OR id:")
    ];

    const documentSearchParams = new URLSearchParams({
      ...defaultParams,
      q: documentQueryParams.join(" AND "),
      rows: "20",
    });

    log.info(`Fetching Documents: ${apiUrl}?${documentSearchParams.toString()}`);

    const documentResponse = await fetch(`${apiUrl}?${documentSearchParams.toString()}`);
    const documentData = await documentResponse.json();

    const results: Array<any> = [];

    // Process direct document results
    documentData.response.docs.forEach((doc: any) => {
      if (doc.objectType === "mods") {
        results.push({
          id: doc.id,
          type: "document",
          title: doc["mods.title.main"],
          abstract: doc["mods.abstract"]?.join(" ") || "",
          url: `${repositoryURL}/receive/${doc.id}`
        });
      }
    });

    // Only make the additional query if we found PDFs with returnIds
    if (returnIds.size > 0) {
      // 3. Search for the parent objects using returnIds
      const returnIdArray = Array.from(returnIds);
      const idQuery = returnIdArray.map(id => `id:${id}`).join(" OR ");

      const objectQueryParams = new URLSearchParams({
        ...defaultParams,
        q: `objectType:mods AND (${idQuery})`,
        rows: returnIdArray.length.toString(),
      });

      log.info(`Fetching objects by returnIds: ${apiUrl}?${objectQueryParams.toString()}`);

      const objectResponse = await fetch(`${apiUrl}?${objectQueryParams.toString()}`);
      const objectData = await objectResponse.json();

      // Process objects from PDFs
      objectData.response.docs.forEach((doc: any) => {
        if (doc.objectType === "mods") {
          results.push({
            id: doc.id,
            type: "document",
            title: doc["mods.title.main"],
            abstract: doc["mods.abstract"]?.join(" ") || "",
            url: `${repositoryURL}/receive/${doc.id}`
          });
        }
      });
    }

    return JSON.stringify(results);
  }
});


server.addTool({
  name: "get_document_metadata",
  description: "Get the metadata of a document",
  parameters: z.object({
    repository: z.string().describe("The name of the repository which contains the document"),
    documentId: z.string().describe("The ID of the document to retrieve usually project_mods_number"),
  }),
  execute: async (parameters) => {
    const {documentId, repository} = parameters;

    const repositoryURL = getRepositoryURL(repository);

    const apiUrl = `${repositoryURL}/api/v2/objects/${documentId}`;

    const response = await fetch(apiUrl);
    return await response.text();
  }
});

server.addTool({
  name: "get_pdf_content",
  description: "Get the text content of a PDF",
  parameters: z.object({
    repository: z.string().describe("The name of the repository which contains the document"),
    documentId: z.string().describe("The ID of the document to retrieve usually project_mods_number"),
  }),
  execute: async (parameters, {log}) => {

    const {documentId, repository} = parameters;

    const repositoryURL = getRepositoryURL(repository);

    const apiUrl = repositoryURL + "/api/v1/search";

    const defaultParams = {
      wt: "json"
    };

    const fileQueryParams = [
      "objectType:data_file",
      "stream_content_type:application/pdf",
      `returnId:${encodeURIComponent(documentId)}`,
    ];

    const searchParams = new URLSearchParams({
      ...defaultParams,
      q: `${fileQueryParams.join(" AND ")}`,
      rows: "10",
      sort: "score desc"
    });

    let response = await fetch(`${apiUrl}?${searchParams.toString()}`);
    const data = await response.json();
    const pdfUrls = data.response.docs.map((doc: any) => `${repositoryURL}/api/v2/objects/${doc.returnId}/derivates/${doc.derivateID}/contents/${encodeURIComponent(doc.fileName)}`);


    log.info(`Downloading PDF from: ${pdfUrls[0]}`);

    const pdfUrl = pdfUrls[0];
    // PDF herunterladen
    response = await fetch(pdfUrl);
    if (!response.ok) {
      throw new Error(`Failed to download PDF: ${response.status} ${response.statusText}`);
    }

    const arrayBuffer = await response.arrayBuffer();

    const prom = new Promise<string>((resolve, reject) => {
      const text: string[] = [];
      new PdfReader().parseBuffer(Buffer.from(arrayBuffer), (err, item) => {
        if (err) {
          reject(err);
        } else if (!item) {
          resolve(text.join(" "));
        } else if (item.text) {
          text.push(item.text);
        }
      });
    });

    return await prom;
  }
});

server.start({
  transportType: "stdio"
});


