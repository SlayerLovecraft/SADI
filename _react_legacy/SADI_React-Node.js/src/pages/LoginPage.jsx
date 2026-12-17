import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { Helmet } from 'react-helmet';
import { useAuth } from '@/contexts/AuthContext';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
  Mail,
  Lock,
  AlertCircle,
  ArrowLeft,
  Building2,
  Stethoscope,
  Eye,
  EyeOff,
  MapPin,
  Phone,
  UserCheck,
  FileText,
  Home,
  MessageSquare,
  CheckCircle2,
  Users,
} from 'lucide-react';
import { useToast } from '@/components/ui/use-toast';
import { authService } from '@/services/authService';

const COUNTRIES_LIST = [
  'Colombia',
  'Ecuador',
  'Perú',
  'Panamá',
  'México',
  'Chile',
  'Argentina',
  'Costa Rica',
  'República Dominicana',
  'Otro',
];

const COLOMBIA_DEPARTMENTS = [
  'Amazonas', 'Antioquia', 'Arauca', 'Atlántico', 'Bogotá, D.C.', 'Bolívar',
  'Boyacá', 'Caldas', 'Caquetá', 'Casanare', 'Cauca', 'Cesar', 'Chocó',
  'Córdoba', 'Cundinamarca', 'Guainía', 'Guaviare', 'Huila', 'La Guajira',
  'Magdalena', 'Meta', 'Nariño', 'Norte de Santander', 'Putumayo', 'Quindío',
  'Risaralda', 'San Andrés y Providencia', 'Santander', 'Sucre', 'Tolima',
  'Valle del Cauca', 'Vaupés', 'Vichada',
];

const INSTITUTION_TYPES = [
  'ESE Municipal',
  'Hospital Departamental',
  'IPS Privada',
  'EPS',
  'Clínica',
  'Centro de Salud',
];

const COMPLEXITY_LEVELS = [
  'Nivel I (Baja Complejidad)',
  'Nivel II (Mediana Complejidad)',
  'Nivel III (Alta Complejidad)',
  'Nivel IV (Especializada)',
];

const INITIAL_REGISTER_FORM = {
  name: '',
  nit: '',
  reps_code: '',
  institution_type: 'ESE Municipal',
  complexity_level: 'Nivel I (Baja Complejidad)',
  country: 'Colombia',
  department: 'Valle del Cauca',
  city: '',
  address: '',
  phone: '',
  contact_name: '',
  estimated_population: '',
  offers_home_care: '',
  offers_whatsapp: '',
  wants_whatsapp_addon: '',
  whatsapp_number: '',
  email: '',
  password: '',
  confirmPassword: '',
};

const LoginPage = ({ initialMode = 'hospital', initialRegister = false }) => {
  const [mode, setMode] = useState(initialMode === 'doctor' ? 'doctor' : 'hospital');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showForgotPassword, setShowForgotPassword] = useState(false);
  const [showRegisterHospital, setShowRegisterHospital] = useState(Boolean(initialRegister));
  const [resetEmail, setResetEmail] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [regForm, setRegForm] = useState(INITIAL_REGISTER_FORM);
  const [showRegPass, setShowRegPass] = useState(false);

  const { loginHospital, loginDoctor, registerHospital, user, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const { toast } = useToast();

  useEffect(() => {
    setMode(initialMode === 'doctor' ? 'doctor' : 'hospital');
    setErrorMessage('');
  }, [initialMode]);

  useEffect(() => {
    if (!authLoading && user) {
      if (user.role === 'doctor') {
        navigate('/doctor/dashboard', { replace: true });
      } else if (user.role !== 'patient' && user.role !== 'paciente') {
        navigate('/dashboard', { replace: true });
      }
    }
  }, [user, authLoading, navigate]);

  const handleModeChange = (nextMode) => {
    setMode(nextMode);
    setErrorMessage('');
    if (nextMode === 'doctor') {
      setShowRegisterHospital(false);
    }
  };

  const updateRegField = (field, value) => {
    setRegForm((prev) => {
      const next = { ...prev, [field]: value };
      if (field === 'country' && value === 'Colombia' && !COLOMBIA_DEPARTMENTS.includes(prev.department)) {
        next.department = 'Valle del Cauca';
      } else if (field === 'country' && value !== 'Colombia' && COLOMBIA_DEPARTMENTS.includes(prev.department)) {
        next.department = '';
      }
      if (field === 'offers_whatsapp' && value === 'si') {
        next.wants_whatsapp_addon = '';
      }
      if (field === 'offers_whatsapp' && value === 'no') {
        next.whatsapp_number = '';
      }
      return next;
    });
    setErrorMessage('');
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setIsSubmitting(true);
    setErrorMessage('');

    try {
      const result =
        mode === 'doctor'
          ? await loginDoctor(email, password)
          : await loginHospital(email, password);

      if (result.success) {
        navigate(mode === 'doctor' ? '/doctor/dashboard' : '/dashboard', { replace: true });
        return;
      }

      if (result.portal === 'doctor' && mode !== 'doctor') {
        setErrorMessage('Este correo es de Auxiliares de Enfermería. Cambia arriba a "Auxiliares de Enfermería" para entrar.');
      } else if (result.portal === 'hospital' && mode !== 'hospital') {
        setErrorMessage('Este correo es de Administración PyP. Cambia arriba a "Administración PyP" para entrar.');
      } else {
        setErrorMessage(result.error || 'Correo o contraseña incorrectos.');
      }

      toast({
        title: 'No se pudo iniciar sesión',
        description: result.error || 'Verifica tu correo y contraseña',
        variant: 'destructive',
      });
    } catch (error) {
      const msg = error?.message || 'Ocurrió un error al intentar ingresar.';
      setErrorMessage(msg);
      toast({
        title: 'Error',
        description: msg,
        variant: 'destructive',
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRegisterSubmit = async (e) => {
    e.preventDefault();
    setErrorMessage('');

    if (!regForm.name.trim() || !regForm.nit.trim() || !regForm.address.trim() || !regForm.city.trim() || !regForm.department.trim()) {
      setErrorMessage('Completa todos los datos obligatorios de la institución y su localidad.');
      return;
    }
    if (!regForm.offers_home_care) {
      setErrorMessage('Indica si la institución ofrece servicio domiciliario.');
      return;
    }
    if (!regForm.offers_whatsapp) {
      setErrorMessage('Indica si la institución ofrece servicio de atención por WhatsApp.');
      return;
    }
    if (regForm.offers_whatsapp === 'no' && !regForm.wants_whatsapp_addon) {
      setErrorMessage('Por favor selecciona si deseas agregar atención por WhatsApp con SADI.');
      return;
    }
    if (regForm.password.length < 6) {
      setErrorMessage('La contraseña debe tener al menos 6 caracteres.');
      return;
    }
    if (regForm.password !== regForm.confirmPassword) {
      setErrorMessage('Las contraseñas no coinciden.');
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await registerHospital({
        name: regForm.name.trim(),
        nit: regForm.nit.trim(),
        reps_code: regForm.reps_code.trim(),
        institution_type: regForm.institution_type,
        complexity_level: regForm.complexity_level,
        country: regForm.country,
        department: regForm.department.trim(),
        city: regForm.city.trim(),
        address: regForm.address.trim(),
        phone: regForm.phone.trim(),
        contact_name: regForm.contact_name.trim(),
        estimated_population: regForm.estimated_population ? Number(regForm.estimated_population) : null,
        offers_home_care: regForm.offers_home_care === 'si',
        offers_whatsapp: regForm.offers_whatsapp === 'si',
        wants_whatsapp_addon: regForm.offers_whatsapp === 'no' ? regForm.wants_whatsapp_addon === 'si' : null,
        whatsapp_number: regForm.offers_whatsapp === 'si' ? regForm.whatsapp_number.trim() : '',
        email: regForm.email.trim().toLowerCase(),
        password: regForm.password,
      });

      if (result.success) {
        setRegForm(INITIAL_REGISTER_FORM);
        navigate('/dashboard', { replace: true });
      } else {
        setErrorMessage(result.error || 'No se pudo completar el registro institucional.');
      }
    } catch (err) {
      setErrorMessage(err?.message || 'Error inesperado al registrar la institución.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleForgotPassword = async (e) => {
    e.preventDefault();
    if (!resetEmail.trim()) {
      setErrorMessage('Escribe tu correo para enviarte el enlace de recuperación.');
      return;
    }

    try {
      const result = await authService.forgotPassword(resetEmail.trim(), 'staff');
      if (result.success) {
        toast({
          title: 'Enlace enviado',
          description: `Revisa tu correo ${resetEmail.trim()} para cambiar tu contraseña.`,
        });
        setResetEmail('');
        setShowForgotPassword(false);
        setErrorMessage('');
      } else {
        setErrorMessage(result.error || 'No se pudo enviar el correo de recuperación.');
      }
    } catch {
      setErrorMessage('No se pudo enviar el correo de recuperación.');
    }
  };

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <div className="flex flex-col items-center gap-3">
          <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600" />
          <p className="text-sm text-slate-600">Cargando...</p>
        </div>
      </div>
    );
  }

  if (showForgotPassword) {
    return (
      <>
        <Helmet>
          <title>Recuperar Contraseña - SADI</title>
        </Helmet>
        <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-50 via-blue-50/60 to-indigo-50 p-4">
          <div className="w-full max-w-md bg-white rounded-2xl shadow-xl border border-slate-200/80 p-8">
            <button
              type="button"
              onClick={() => {
                setShowForgotPassword(false);
                setErrorMessage('');
              }}
              className="inline-flex items-center gap-2 text-sm text-slate-600 hover:text-slate-900 mb-6"
            >
              <ArrowLeft className="h-4 w-4" />
              Volver al inicio de sesión
            </button>

            <div className="text-center mb-6">
              <img src="/images/SADI_logo.png" alt="SADI" className="h-16 w-auto mx-auto mb-3" />
              <h1 className="text-2xl font-bold text-slate-900">Recuperar contraseña</h1>
              <p className="text-sm text-slate-500 mt-1">
                Escribe tu correo institucional y te enviaremos los pasos.
              </p>
            </div>

            {errorMessage && (
              <div className="mb-5 p-3.5 bg-red-50 border border-red-200 rounded-xl text-sm text-red-700 flex items-start gap-2.5">
                <AlertCircle className="h-4 w-4 mt-0.5 flex-shrink-0" />
                <span>{errorMessage}</span>
              </div>
            )}

            <form onSubmit={handleForgotPassword} className="space-y-5">
              <div>
                <Label htmlFor="reset-email" className="text-slate-700 font-medium">
                  Correo electrónico
                </Label>
                <div className="relative mt-1.5">
                  <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <input
                    id="reset-email"
                    type="email"
                    value={resetEmail}
                    onChange={(e) => {
                      setResetEmail(e.target.value);
                      setErrorMessage('');
                    }}
                    className="w-full pl-10 pr-4 py-3 border border-slate-300 rounded-xl text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                    placeholder="tu.correo@hospital.com"
                    required
                  />
                </div>
              </div>

              <Button type="submit" className="w-full py-3 rounded-xl text-base font-semibold bg-blue-600 hover:bg-blue-700 text-white">
                Enviar enlace
              </Button>
            </form>
          </div>
        </div>
      </>
    );
  }

  if (showRegisterHospital) {
    const inputCls =
      'w-full px-3.5 py-2.5 border border-slate-300 rounded-xl text-sm text-slate-900 placeholder:text-slate-400 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent';

    return (
      <>
        <Helmet>
          <title>Registro de Hospital / Institución - SADI</title>
        </Helmet>
        <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-50 via-blue-50/60 to-indigo-50 p-4 py-8">
          <div className="w-full max-w-2xl bg-white rounded-2xl shadow-xl border border-slate-200/80 p-6 sm:p-8">
            <button
              type="button"
              onClick={() => {
                setShowRegisterHospital(false);
                setErrorMessage('');
              }}
              className="inline-flex items-center gap-2 text-xs font-semibold text-slate-600 hover:text-slate-900 mb-5"
            >
              <ArrowLeft className="h-4 w-4" />
              Volver al inicio de sesión
            </button>

            <div className="flex items-center gap-4 pb-5 border-b border-slate-100 mb-6">
              <img src="/images/SADI_logo.png" alt="SADI" className="h-12 w-auto shrink-0" />
              <div>
                <h1 className="text-xl sm:text-2xl font-bold text-slate-900">
                  Registro de Hospital o Institución
                </h1>
                <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
                  Completa el perfil institucional para habilitar tu panel PyP, mapa territorial y facturación RIPS.
                </p>
              </div>
            </div>

            {errorMessage && (
              <div className="mb-5 p-3.5 bg-red-50 border border-red-200 rounded-xl text-xs sm:text-sm text-red-700 flex items-start gap-2.5">
                <AlertCircle className="h-4 w-4 mt-0.5 flex-shrink-0" />
                <span>{errorMessage}</span>
              </div>
            )}

            <form onSubmit={handleRegisterSubmit} className="space-y-6">
              {/* BLOQUE 1: DATOS INSTITUCIONALES */}
              <div className="space-y-3.5">
                <div className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-blue-800">
                  <Building2 className="h-4 w-4" />
                  1. Datos Institucionales
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div className="sm:col-span-2">
                    <Label htmlFor="reg-name" className="text-xs font-semibold text-slate-700">
                      Nombre del Hospital / ESE / IPS *
                    </Label>
                    <input
                      id="reg-name"
                      type="text"
                      value={regForm.name}
                      onChange={(e) => updateRegField('name', e.target.value)}
                      placeholder="Ej: ESE Hospital Local San José"
                      className={`mt-1 ${inputCls}`}
                      required
                    />
                  </div>

                  <div>
                    <Label htmlFor="reg-nit" className="text-xs font-semibold text-slate-700">
                      NIT (con dígito de verificación) *
                    </Label>
                    <div className="relative mt-1">
                      <FileText className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                      <input
                        id="reg-nit"
                        type="text"
                        value={regForm.nit}
                        onChange={(e) => updateRegField('nit', e.target.value)}
                        placeholder="Ej: 890.102.030-4"
                        className={`${inputCls} pl-9`}
                        required
                      />
                    </div>
                  </div>

                  <div>
                    <Label htmlFor="reg-reps" className="text-xs font-semibold text-slate-700">
                      Código de Habilitación REPS (para RIPS)
                    </Label>
                    <input
                      id="reg-reps"
                      type="text"
                      value={regForm.reps_code}
                      onChange={(e) => updateRegField('reps_code', e.target.value)}
                      placeholder="Ej: 760010012301 (opcional)"
                      className={`mt-1 ${inputCls}`}
                    />
                  </div>

                  <div>
                    <Label htmlFor="reg-type" className="text-xs font-semibold text-slate-700">
                      Tipo de Institución *
                    </Label>
                    <select
                      id="reg-type"
                      value={regForm.institution_type}
                      onChange={(e) => updateRegField('institution_type', e.target.value)}
                      className={`mt-1 ${inputCls}`}
                      required
                    >
                      {INSTITUTION_TYPES.map((t) => (
                        <option key={t} value={t}>{t}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <Label htmlFor="reg-complexity" className="text-xs font-semibold text-slate-700">
                      Nivel de Complejidad
                    </Label>
                    <select
                      id="reg-complexity"
                      value={regForm.complexity_level}
                      onChange={(e) => updateRegField('complexity_level', e.target.value)}
                      className={`mt-1 ${inputCls}`}
                    >
                      {COMPLEXITY_LEVELS.map((lvl) => (
                        <option key={lvl} value={lvl}>{lvl}</option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              {/* BLOQUE 2: LOCALIDAD Y DIRECCIÓN */}
              <div className="space-y-3.5 pt-2 border-t border-slate-100">
                <div className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-blue-800">
                  <MapPin className="h-4 w-4" />
                  2. Localidad y Ubicación
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  <div>
                    <Label htmlFor="reg-country" className="text-xs font-semibold text-slate-700">
                      País *
                    </Label>
                    <select
                      id="reg-country"
                      value={regForm.country}
                      onChange={(e) => updateRegField('country', e.target.value)}
                      className={`mt-1 ${inputCls}`}
                      required
                    >
                      {COUNTRIES_LIST.map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <Label htmlFor="reg-department" className="text-xs font-semibold text-slate-700">
                      Departamento / Estado *
                    </Label>
                    {regForm.country === 'Colombia' ? (
                      <select
                        id="reg-department"
                        value={regForm.department}
                        onChange={(e) => updateRegField('department', e.target.value)}
                        className={`mt-1 ${inputCls}`}
                        required
                      >
                        <option value="">Selecciona departamento...</option>
                        {COLOMBIA_DEPARTMENTS.map((d) => (
                          <option key={d} value={d}>{d}</option>
                        ))}
                      </select>
                    ) : (
                      <input
                        id="reg-department"
                        type="text"
                        value={regForm.department}
                        onChange={(e) => updateRegField('department', e.target.value)}
                        placeholder="Departamento o provincia"
                        className={`mt-1 ${inputCls}`}
                        required
                      />
                    )}
                  </div>

                  <div>
                    <Label htmlFor="reg-city" className="text-xs font-semibold text-slate-700">
                      Ciudad / Municipio *
                    </Label>
                    <input
                      id="reg-city"
                      type="text"
                      value={regForm.city}
                      onChange={(e) => updateRegField('city', e.target.value)}
                      placeholder="Ej: Santiago de Cali"
                      className={`mt-1 ${inputCls}`}
                      required
                    />
                  </div>

                  <div className="sm:col-span-3">
                    <Label htmlFor="reg-address" className="text-xs font-semibold text-slate-700">
                      Dirección de la Sede Principal *
                    </Label>
                    <input
                      id="reg-address"
                      type="text"
                      value={regForm.address}
                      onChange={(e) => updateRegField('address', e.target.value)}
                      placeholder="Ej: Calle 5 # 36-08, Barrio San Fernando"
                      className={`mt-1 ${inputCls}`}
                      required
                    />
                  </div>
                </div>
              </div>

              {/* BLOQUE 3: SERVICIOS Y CONTACTO PYP */}
              <div className="space-y-3.5 pt-2 border-t border-slate-100">
                <div className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-blue-800">
                  <Home className="h-4 w-4" />
                  3. Servicios Asistenciales y Contacto PyP
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <Label htmlFor="reg-homecare" className="text-xs font-semibold text-slate-700">
                      ¿Ofrecen servicio Domiciliario? *
                    </Label>
                    <select
                      id="reg-homecare"
                      value={regForm.offers_home_care}
                      onChange={(e) => updateRegField('offers_home_care', e.target.value)}
                      className={`mt-1 ${inputCls}`}
                      required
                    >
                      <option value="">Selecciona una opción...</option>
                      <option value="si">Sí, ofrecemos atención domiciliaria</option>
                      <option value="no">No ofrecemos servicio domiciliario</option>
                    </select>
                  </div>

                  <div>
                    <Label htmlFor="reg-whatsapp" className="text-xs font-semibold text-slate-700">
                      ¿Ofrecen servicio de atención por WhatsApp? *
                    </Label>
                    <select
                      id="reg-whatsapp"
                      value={regForm.offers_whatsapp}
                      onChange={(e) => updateRegField('offers_whatsapp', e.target.value)}
                      className={`mt-1 ${inputCls}`}
                      required
                    >
                      <option value="">Selecciona una opción...</option>
                      <option value="si">Sí, ya contamos con atención por WhatsApp</option>
                      <option value="no">No ofrecemos atención por WhatsApp</option>
                    </select>
                  </div>

                  {/* SELECT CONDICIONAL SOLICITADO: si NO ofrecen WhatsApp, preguntar si lo desean */}
                  {regForm.offers_whatsapp === 'no' && (
                    <div className="sm:col-span-2 p-3.5 rounded-xl bg-blue-50/80 border border-blue-200 space-y-1.5">
                      <Label
                        htmlFor="reg-wants-whatsapp"
                        className="text-xs font-bold text-blue-900 flex items-center gap-1.5"
                      >
                        <MessageSquare className="h-3.5 w-3.5 text-blue-600" />
                        ¿Desean habilitar el servicio de atención por WhatsApp con SADI? *
                      </Label>
                      <select
                        id="reg-wants-whatsapp"
                        value={regForm.wants_whatsapp_addon}
                        onChange={(e) => updateRegField('wants_whatsapp_addon', e.target.value)}
                        className={inputCls}
                        required
                      >
                        <option value="">Selecciona una opción...</option>
                        <option value="si">Sí, deseamos integrar atención por WhatsApp</option>
                        <option value="no">No por el momento</option>
                      </select>
                    </div>
                  )}

                  {regForm.offers_whatsapp === 'si' && (
                    <div className="sm:col-span-2">
                      <Label htmlFor="reg-whatsapp-number" className="text-xs font-semibold text-slate-700">
                        Línea oficial de WhatsApp institucional (opcional)
                      </Label>
                      <input
                        id="reg-whatsapp-number"
                        type="tel"
                        value={regForm.whatsapp_number}
                        onChange={(e) => updateRegField('whatsapp_number', e.target.value)}
                        placeholder="Ej: +57 300 123 4567"
                        className={`mt-1 ${inputCls}`}
                      />
                    </div>
                  )}

                  <div>
                    <Label htmlFor="reg-contact-name" className="text-xs font-semibold text-slate-700">
                      Responsable / Coordinador PyP *
                    </Label>
                    <div className="relative mt-1">
                      <UserCheck className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                      <input
                        id="reg-contact-name"
                        type="text"
                        value={regForm.contact_name}
                        onChange={(e) => updateRegField('contact_name', e.target.value)}
                        placeholder="Nombre completo del coordinador"
                        className={`${inputCls} pl-9`}
                        required
                      />
                    </div>
                  </div>

                  <div>
                    <Label htmlFor="reg-phone" className="text-xs font-semibold text-slate-700">
                      Teléfono institucional / PBX *
                    </Label>
                    <div className="relative mt-1">
                      <Phone className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                      <input
                        id="reg-phone"
                        type="tel"
                        value={regForm.phone}
                        onChange={(e) => updateRegField('phone', e.target.value)}
                        placeholder="Ej: +57 602 555 1234"
                        className={`${inputCls} pl-9`}
                        required
                      />
                    </div>
                  </div>

                  <div className="sm:col-span-2">
                    <Label htmlFor="reg-pop" className="text-xs font-semibold text-slate-700">
                      Población afiliada / censada estimada (opcional)
                    </Label>
                    <div className="relative mt-1">
                      <Users className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                      <input
                        id="reg-pop"
                        type="number"
                        min="0"
                        value={regForm.estimated_population}
                        onChange={(e) => updateRegField('estimated_population', e.target.value)}
                        placeholder="Ej: 45000"
                        className={`${inputCls} pl-9`}
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* BLOQUE 4: CREDENCIALES DE ACCESO */}
              <div className="space-y-3.5 pt-2 border-t border-slate-100">
                <div className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-blue-800">
                  <Lock className="h-4 w-4" />
                  4. Credenciales de Acceso (Administración PyP)
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div className="sm:col-span-2">
                    <Label htmlFor="reg-email" className="text-xs font-semibold text-slate-700">
                      Correo electrónico institucional *
                    </Label>
                    <div className="relative mt-1">
                      <Mail className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                      <input
                        id="reg-email"
                        type="email"
                        value={regForm.email}
                        onChange={(e) => updateRegField('email', e.target.value)}
                        placeholder="coordinacion.pyp@hospital.gov.co"
                        className={`${inputCls} pl-9`}
                        required
                      />
                    </div>
                  </div>

                  <div>
                    <Label htmlFor="reg-password" className="text-xs font-semibold text-slate-700">
                      Contraseña (mín. 6 caracteres) *
                    </Label>
                    <div className="relative mt-1">
                      <input
                        id="reg-password"
                        type={showRegPass ? 'text' : 'password'}
                        value={regForm.password}
                        onChange={(e) => updateRegField('password', e.target.value)}
                        placeholder="Crea una contraseña segura"
                        className={`${inputCls} pr-10`}
                        minLength={6}
                        required
                      />
                      <button
                        type="button"
                        onClick={() => setShowRegPass((v) => !v)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                      >
                        {showRegPass ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>

                  <div>
                    <Label htmlFor="reg-confirm-password" className="text-xs font-semibold text-slate-700">
                      Confirmar contraseña *
                    </Label>
                    <input
                      id="reg-confirm-password"
                      type={showRegPass ? 'text' : 'password'}
                      value={regForm.confirmPassword}
                      onChange={(e) => updateRegField('confirmPassword', e.target.value)}
                      placeholder="Repite la contraseña"
                      className={`mt-1 ${inputCls}`}
                      minLength={6}
                      required
                    />
                  </div>
                </div>
              </div>

              <div className="pt-2 flex flex-col sm:flex-row items-center gap-3">
                <Button
                  type="submit"
                  disabled={isSubmitting}
                  className="w-full py-3 rounded-xl text-sm sm:text-base font-semibold bg-blue-600 hover:bg-blue-700 text-white shadow-sm gap-2"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  {isSubmitting ? 'Registrando institución...' : 'Completar Registro e Ingresar a SADI'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <Helmet>
        <title>{mode === 'doctor' ? 'Auxiliares de Enfermería - SADI' : 'Administración PyP - SADI'}</title>
      </Helmet>
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-50 via-blue-50/60 to-indigo-50 p-4">
        <div className="w-full max-w-md bg-white rounded-2xl shadow-xl border border-slate-200/80 p-8">
          {/* Logo y bienvenida */}
          <div className="text-center mb-7">
            <img src="/images/SADI_logo.png" alt="SADI" className="h-16 w-auto mx-auto mb-3" />
            <h1 className="text-2xl font-bold text-slate-900">Bienvenido a SADI</h1>
            <p className="text-sm text-slate-500 mt-1">
              Elige cómo deseas ingresar y escribe tus datos
            </p>
          </div>

          {/* Selector claro de perfil institucional */}
          <div className="grid grid-cols-2 gap-1.5 p-1.5 bg-slate-100 rounded-xl mb-6" role="tablist" aria-label="Tipo de acceso">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'hospital'}
              onClick={() => handleModeChange('hospital')}
              className={`flex items-center justify-center gap-1.5 py-2.5 px-2 rounded-lg text-xs sm:text-[13px] font-semibold transition-all leading-tight text-center ${
                mode === 'hospital'
                  ? 'bg-white text-blue-700 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Building2 className="h-4 w-4 shrink-0" />
              <span>Administración PyP</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'doctor'}
              onClick={() => handleModeChange('doctor')}
              className={`flex items-center justify-center gap-1.5 py-2.5 px-2 rounded-lg text-xs sm:text-[13px] font-semibold transition-all leading-tight text-center ${
                mode === 'doctor'
                  ? 'bg-white text-blue-700 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Stethoscope className="h-4 w-4 shrink-0" />
              <span>Auxiliares de Enfermería</span>
            </button>
          </div>

          {/* Error claro */}
          {errorMessage && (
            <div className="mb-5 p-3.5 bg-red-50 border border-red-200 rounded-xl text-sm text-red-700 flex items-start gap-2.5">
              <AlertCircle className="h-4 w-4 mt-0.5 flex-shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* Formulario simple */}
          <form onSubmit={handleSubmit} className="space-y-5">
            <div>
              <Label htmlFor="email" className="text-slate-700 font-medium">
                Correo electrónico
              </Label>
              <div className="relative mt-1.5">
                <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                <input
                  id="email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setErrorMessage('');
                  }}
                  className="w-full pl-10 pr-4 py-3 border border-slate-300 rounded-xl text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                  placeholder={mode === 'doctor' ? 'nombre@sadi.med.co' : 'correo@hospital.com'}
                  required
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <Label htmlFor="password" className="text-slate-700 font-medium">
                  Contraseña
                </Label>
                {mode === 'hospital' && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowForgotPassword(true);
                      setErrorMessage('');
                    }}
                    className="text-xs font-medium text-blue-600 hover:underline"
                  >
                    ¿Olvidaste tu contraseña?
                  </button>
                )}
              </div>
              <div className="relative">
                <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                <input
                  id="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    setErrorMessage('');
                  }}
                  className="w-full pl-10 pr-11 py-3 border border-slate-300 rounded-xl text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                  placeholder="Escribe tu contraseña"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-1"
                  aria-label={showPassword ? 'Ocultar contraseña' : 'Ver contraseña'}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <Button
              type="submit"
              disabled={isSubmitting}
              className="w-full py-3 rounded-xl text-base font-semibold bg-blue-600 hover:bg-blue-700 text-white shadow-sm"
            >
              {isSubmitting
                ? 'Ingresando...'
                : mode === 'doctor'
                ? 'Entrar como Auxiliares de Enfermería'
                : 'Entrar como Administración PyP'}
            </Button>
          </form>

          {mode === 'hospital' && (
            <div className="mt-6 pt-5 border-t border-slate-100 text-center">
              <p className="text-xs text-slate-500 mb-2">
                ¿Tu hospital o ESE aún no tiene cuenta en SADI?
              </p>
              <button
                type="button"
                onClick={() => {
                  setShowRegisterHospital(true);
                  setErrorMessage('');
                }}
                className="inline-flex items-center justify-center gap-1.5 text-xs font-bold text-blue-700 hover:text-blue-800 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-xl px-4 py-2 transition-colors w-full"
              >
                <Building2 className="h-3.5 w-3.5" />
                Registrar Hospital / Institución
              </button>
            </div>
          )}
        </div>
      </div>
    </>
  );
};

export default LoginPage;
