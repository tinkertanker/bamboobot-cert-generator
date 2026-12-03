import { useState, useCallback } from "react";
import type { TableData, Positions, PdfFile } from "@/types/certificate";
import { getFontReferenceDimensions } from "@/utils/fontScale";
import { toPdfEntries, toPdfPositions } from "@/utils/pdf-payload";

export interface UsePdfGenerationProps {
  tableData: TableData[];
  positions: Positions;
  uploadedFile: File | string | null;
  selectedNamingColumn: string;
  setSelectedNamingColumn: (column: string) => void;
}

export interface UsePdfGenerationReturn {
  isGenerating: boolean;
  isGeneratingIndividual: boolean;
  generatedPdfUrl: string | null;
  pdfDownloadUrl: string | null;
  individualPdfsData: PdfFile[] | null;
  generatePdf: () => Promise<void>;
  generateIndividualPdfs: () => Promise<void>;
  handleDownloadPdf: () => void;
  setGeneratedPdfUrl: (url: string | null) => void;
  setIndividualPdfsData: (data: { filename: string; url: string; originalIndex: number }[] | null) => void;
  clearPdfData: () => void;
}

export function usePdfGeneration({
  tableData,
  positions,
  uploadedFile,
  selectedNamingColumn,
  setSelectedNamingColumn
}: UsePdfGenerationProps): UsePdfGenerationReturn {
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [isGeneratingIndividual, setIsGeneratingIndividual] = useState<boolean>(false);
  const [generatedPdfUrl, setGeneratedPdfUrl] = useState<string | null>(null);
  const [pdfDownloadUrl, setPdfDownloadUrl] = useState<string | null>(null);
  const [individualPdfsData, setIndividualPdfsData] = useState<
    { filename: string; url: string; originalIndex: number }[] | null
  >(null);

  const prepareDataForApi = useCallback(() => toPdfEntries(tableData, positions), [tableData, positions]);
  const preparePositionsForApi = useCallback(() => toPdfPositions(positions), [positions]);

  // Helper function to get container dimensions
  // Font sizes are relative to a fixed reference width, not the live preview
  const getContainerDimensions = useCallback(() => getFontReferenceDimensions(), []);

  const generatePdf = useCallback(async () => {
    if (!uploadedFile) {
      console.error("No template file uploaded");
      alert("Please upload a template image first");
      return;
    }

    setIsGenerating(true);
    try {
      const containerDimensions = getContainerDimensions();

      const response = await fetch("/api/generate", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          templateFilename: typeof uploadedFile === 'string' ? uploadedFile : uploadedFile.name,
          uiContainerDimensions: containerDimensions,
          data: prepareDataForApi(),
          positions: preparePositionsForApi()
        })
      });
      
      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.error || 'Failed to generate PDF');
      }
      
      const data = await response.json();
      setGeneratedPdfUrl(data.outputPath);
      setPdfDownloadUrl(data.outputPath);
      setIsGenerating(false);
    } catch (error) {
      console.error("Error generating PDF:", error);
      alert(error instanceof Error ? error.message : "Error generating PDF. Please try again.");
      setIsGenerating(false);
    }
  }, [uploadedFile, getContainerDimensions, prepareDataForApi, preparePositionsForApi]);

  const generateIndividualPdfs = useCallback(async (overrideFilename?: string) => {
    // Use the override filename if provided (from fresh upload), otherwise use state
    const fileToUse = overrideFilename || uploadedFile;
    
    if (!fileToUse) {
      console.error("No template file uploaded");
      alert("Please upload a template image first");
      return;
    }

    setIsGeneratingIndividual(true);
    try {
      const containerDimensions = getContainerDimensions();

      // Determine the filename to send to the API
      let templateFilename: string;
      if (overrideFilename) {
        // Use the provided filename (after fresh upload)
        templateFilename = overrideFilename;
      } else if (typeof uploadedFile === 'string') {
        // Already uploaded, use the string filename
        templateFilename = uploadedFile;
      } else if (uploadedFile) {
        // File object - use its name (though this might fail if not uploaded)
        console.warn('Using File object name - this may cause template not found errors if file is not uploaded to server yet');
        templateFilename = uploadedFile.name;
      } else {
        throw new Error('No valid template filename');
      }

      const response = await fetch("/api/generate", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          mode: "individual",
          templateFilename,
          uiContainerDimensions: containerDimensions,
          namingColumn: selectedNamingColumn,
          data: prepareDataForApi(),
          positions: preparePositionsForApi()
        })
      });
      
      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.error || 'Failed to generate individual PDFs');
      }
      
      const data = await response.json();

      // Set initial naming column to first column
      if (tableData.length > 0 && !selectedNamingColumn) {
        setSelectedNamingColumn(Object.keys(tableData[0])[0]);
      }

      setIndividualPdfsData(data.files);
      setIsGeneratingIndividual(false);
    } catch (error) {
      console.error("Error generating individual PDFs:", error);
      alert(error instanceof Error ? error.message : "Error generating individual PDFs. Please try again.");
      setIsGeneratingIndividual(false);
    }
  }, [
    uploadedFile,
    selectedNamingColumn,
    tableData,
    setSelectedNamingColumn,
    getContainerDimensions,
    prepareDataForApi,
    preparePositionsForApi
  ]);

  const handleDownloadPdf = useCallback(() => {
    if (pdfDownloadUrl) {
      // Use force-download API to ensure proper download
      const downloadUrl = `/api/force-download?url=${encodeURIComponent(pdfDownloadUrl)}&filename=generated_certificates.pdf`;
      window.location.href = downloadUrl;
    }
  }, [pdfDownloadUrl]);

  const clearPdfData = useCallback(() => {
    setGeneratedPdfUrl(null);
    setPdfDownloadUrl(null);
    setIndividualPdfsData(null);
    setIsGenerating(false);
    setIsGeneratingIndividual(false);
  }, []);

  return {
    isGenerating,
    isGeneratingIndividual,
    generatedPdfUrl,
    pdfDownloadUrl,
    individualPdfsData,
    generatePdf,
    generateIndividualPdfs,
    handleDownloadPdf,
    setGeneratedPdfUrl,
    setIndividualPdfsData,
    clearPdfData,
  };
}
